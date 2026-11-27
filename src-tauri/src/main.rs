// KKR Desktop POS — Tauri v2 shell.
//
// What this does:
//   1. On startup, spawns the local sidecars (in order):
//        (a) bundled Postgres  (resources/postgres/bin/pg_ctl.exe)
//        (b) database provisioning — create the DB if missing, apply any
//            unapplied migrations (resources/db-init/*.sql), apply the
//            idempotent first-run seed. First run only takes minutes;
//            later runs skip everything already applied.
//        (c) Node sidecar      (resources/node/node.exe + resources/pos-server/apps/app/server.js,
//                               the Next.js standalone server, on 127.0.0.1:3000)
//        (d) AsanHub/AsanPrint (resources/asanprint/AsanPrint.exe) — ONLY if present.
//   2. Waits until the Node server answers on 127.0.0.1:3000, then shows the
//      main window pointed at it. The POS UI is the web app itself — no
//      separate frontend is bundled (see ../src/index.html, a loading splash
//      used only if the window is ever opened before the server is up).
//   3. On exit, stops every sidecar it started (pg_ctl stop for Postgres,
//      process kill for Node / AsanPrint) so nothing is left running.
//   4. Exposes two commands to the UI:
//        get_last_synced  — reads %APPDATA%/com.asantech.kkr-desktop/sync-state.json
//        open_sync_status — opens that file with its default viewer.
//
// Everything is local: no network call is made by this shell except the
// localhost health probe, the Tauri updater check (opt-in, see
// tauri.conf.json), and answering tablet discovery probes on the LAN
// (UDP :47474, reply only — tablets find this till automatically, even
// after the router changes this PC's IP). Live
// (pos.kkrrestaurant.com) is never touched.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hasher},
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// CREATE_NO_WINDOW — every sidecar (initdb/pg_ctl/psql/node) is a
/// console-subsystem exe; spawned from this GUI app without this flag,
/// Windows opens a black console window for each one. Provisioning runs
/// psql ~140 times on first run, so the owner's screen filled with
/// flashing black windows (video, Nov 26). Never spawn without it.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

// ---------------------------------------------------------------------------
// Config (env overrides, then defaults). Ports are loopback-only by design.
// ---------------------------------------------------------------------------

/// Port the Next.js standalone server listens on.
fn pos_port() -> u16 {
    std::env::var("KKR_DESKTOP_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000)
}

/// Port the bundled Postgres listens on.
fn pg_port() -> u16 {
    std::env::var("KKR_PG_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5432)
}

/// Port the realtime (Socket.IO) sidecar listens on. The POS UI derives
/// http://localhost:<this port> itself for localhost/IP hosts
/// (apps/app/lib/useRealtime.ts realtimeUrl), so it must stay 4000
/// unless that UI code changes too.
fn realtime_port() -> u16 {
    std::env::var("KKR_REALTIME_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4000)
}

/// Postgres database name (single tenant — this desktop install is one restaurant).
fn pg_database() -> String {
    std::env::var("KKR_PG_DATABASE").unwrap_or_else(|_| "kkr_desktop".to_string())
}

/// App-managed secret: env override if set, else a file in the data dir
/// (read if present, generated + saved on first run). The till PC owner
/// never sets or sees these — the app manages its own local database
/// password and AUTH_SECRET so a clean install works with zero setup.
/// Files live in %APPDATA%/com.asantech.kkr-desktop (user-private). Loopback-only
/// threat model: the secret protects the local DB from other local apps.
fn managed_secret(app: &AppHandle, env_key: &str, filename: &str, len: usize) -> Result<String, String> {
    if let Ok(v) = std::env::var(env_key) {
        if !v.trim().is_empty() {
            return Ok(v);
        }
    }
    let path = data_dir(app).join(filename);
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let existing = existing.trim().to_string();
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let secret = generate_secret(len);
    std::fs::create_dir_all(data_dir(app)).map_err(|e| format!("data dir: {e}"))?;
    std::fs::write(&path, &secret).map_err(|e| format!("write {}: {e}", path.display()))?;
    log(&format!("Generated local secret file {}", path.display()));
    Ok(secret)
}

/// Alphanumeric secret from OS-seeded hash state + time + pid (std only).
fn generate_secret(len: usize) -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let mut state = {
        let mut h = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        h.write_u64(nanos);
        h.write_u32(std::process::id());
        h.finish() | 1
    };
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        // xorshift64*
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        let v = state.wrapping_mul(0x2545F4914F6CDD1D);
        out.push(CHARS[(v % CHARS.len() as u64) as usize] as char);
    }
    out
}

/// Local Postgres password (superuser `postgres` and app role `pos_app`
/// share it). Env KKR_PG_PASSWORD overrides; otherwise app-managed.
fn pg_password(app: &AppHandle) -> Result<String, String> {
    managed_secret(app, "KKR_PG_PASSWORD", "pg-password.txt", 24)
}

/// AUTH_SECRET for the POS server (JWT signing). Must be stable across
/// restarts or sessions die — hence stored, not regenerated per run.
fn auth_secret(app: &AppHandle) -> Result<String, String> {
    managed_secret(app, "KKR_AUTH_SECRET", "auth-secret.txt", 48)
}

/// REALTIME_PUBLISH_KEY shared by the realtime sidecar and the POS
/// server (production generates one per tenant — docker-compose.kkr.yml;
/// the realtime service rejects /publish calls without it when set).
fn realtime_publish_key(app: &AppHandle) -> Result<String, String> {
    managed_secret(app, "KKR_REALTIME_PUBLISH_KEY", "realtime-publish-key.txt", 32)
}

// ---------------------------------------------------------------------------
// Sidecar state
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Sidecars {
    /// Node (Next.js standalone server) child process.
    node: Option<Child>,
    /// Realtime (Socket.IO) child process.
    realtime: Option<Child>,
    /// AsanHub / AsanPrint child process, if it was started.
    asanprint: Option<Child>,
    /// Postgres data dir, so shutdown can run `pg_ctl stop` (pg_ctl start
    /// daemonises, so there is no Child handle to kill for Postgres).
    pg_data_dir: Option<PathBuf>,
}

struct AppState {
    sidecars: Mutex<Sidecars>,
}

/// %APPDATA%/com.asantech.kkr-desktop/sidecars.log — set once at setup so log()
/// can append without an AppHandle. The owner can send this file (plus
/// postgres.log / provision.log / node-server.log) when something fails.
static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

fn log(msg: &str) {
    eprintln!("[kkr-desktop] {msg}");
    if let Some(path) = LOG_FILE.get() {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "[{secs}] {msg}");
        }
    }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/// Per-user data dir: %APPDATA%/com.asantech.kkr-desktop
/// (Tauri app_data_dir — same folder the sync engine and logs use).
fn data_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("KKR Desktop POS"))
}

/// Path of the sync-state file the sync engine maintains.
/// Written by sync/ (see docs/tauri-scaffold.md); read by get_last_synced.
fn sync_state_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("sync-state.json")
}

/// Bundled sidecar files live under the Tauri resource dir:
///   <install>/resources/node/node.exe
///   <install>/resources/pos-server/apps/app/server.js
///   <install>/resources/realtime/server.js (+ its node_modules)
///   <install>/resources/postgres/bin/{pg_ctl,initdb,postgres}.exe
///   <install>/resources/asanprint/AsanPrint.exe
///   <install>/resources/media/<tenant_id>/<file> (bundled menu photos)
/// Strip the Windows verbatim-path prefix (`\\?\`) that Tauri's
/// resource_dir carries. Sidecars that shell out to sibling binaries
/// (initdb -> `postgres -V`) break on `//?/`-prefixed paths ("The system
/// cannot find the path specified" — owner's 0.1.8 postgres-init.log).
fn clean_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn resource(app: &AppHandle, rel: &str) -> PathBuf {
    let base = app
        .path()
        .resource_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    // Our NSIS installer lays sidecars out under <install>/resources/<rel>;
    // Tauri's own bundler would use <install>/<rel>. Accept both so the
    // shell works regardless of which packaging route produced the install.
    let with_resources = base.join("resources").join(rel);
    if with_resources.exists() {
        clean_path(with_resources)
    } else {
        clean_path(base.join(rel))
    }
}

// ---------------------------------------------------------------------------
// Auto-update (checked once at startup, before any sidecar starts)
// ---------------------------------------------------------------------------

/// Check the update feed (tauri.conf.json plugins.updater.endpoints) once
/// at startup. If a newer signed version exists, download + install it
/// and exit — the installer relaunches the app (see the .nsi silent-run
/// relaunch), and the new version starts its sidecars normally. Bounded
/// to 20s so an offline till never hangs at startup; any error → proceed
/// on the current version. Runs BEFORE sidecars start, so an update
/// never interrupts a live till session.
fn check_and_install_update(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    std::thread::spawn(move || {
        let result = tauri::async_runtime::block_on(async move {
            let updater = handle.updater().map_err(|e| e.to_string())?;
            updater.check().await.map_err(|e| e.to_string())
        });
        let _ = tx.send(result);
    });
    let update = match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Ok(Some(update))) => update,
        Ok(Ok(None)) => {
            log("Update check: already on the latest version");
            return;
        }
        Ok(Err(e)) => {
            log(&format!("Update check failed (continuing): {e}"));
            return;
        }
        Err(_) => {
            log("Update check timed out after 20s (continuing)");
            return;
        }
    };
    log(&format!("Update available: {} — downloading", update.version));
    let installed = tauri::async_runtime::block_on(async move {
        update.download_and_install(|_, _| {}, || {}).await
    });
    match installed {
        Ok(()) => {
            // On Windows the updater exits this process itself after
            // launching the installer; exit(0) covers the case where it
            // returns with us still alive. The installer relaunches the
            // app (silent-run relaunch in the .nsi).
            log("Update installed — exiting so the installer can finish");
            std::process::exit(0);
        }
        Err(e) => {
            log(&format!("Update install failed (continuing on current version): {e}"));
        }
    }
}

// ---------------------------------------------------------------------------
// Postgres sidecar
// ---------------------------------------------------------------------------

fn start_postgres(app: &AppHandle, state: &State<AppState>) -> Result<(), String> {
    let pg_ctl = resource(app, "postgres/bin/pg_ctl.exe");
    let initdb = resource(app, "postgres/bin/initdb.exe");
    if !pg_ctl.exists() {
        // Postgres bundle not packaged yet (Phase 2/3) — log and continue so
        // the shell still starts; the Node server will fail its DB connect
        // loudly instead of the app dying silently here.
        log("Postgres sidecar not bundled (resources/postgres missing) — skipping; see docs/tauri-scaffold.md");
        return Ok(());
    }
    let app_data = data_dir(app);
    let data_dir = app_data.join("postgres-data");
    let log_file = data_dir.join("postgres.log");
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("pg data dir: {e}"))?;

    // First run: initialise the cluster (once — initdb refuses a non-empty dir).
    if !data_dir.join("PG_VERSION").exists() {
        log("Postgres data dir empty — running initdb (first run only)");
        let password = pg_password(app)?;
        // initdb takes the superuser password ONLY via --pwfile (it ignores
        // PGPASSWORD). UTF8 + C locale so Urdu text stores correctly on any
        // Windows locale. The pwfile must live OUTSIDE the data dir:
        // initdb refuses a non-empty data directory (same trap as the
        // postgres.log bug) — it goes in the app data root and is deleted
        // right after initdb.
        let pwfile = app_data.join(".initdb-pwfile.tmp");
        std::fs::write(&pwfile, &password).map_err(|e| format!("pwfile write: {e}"))?;
        // initdb output must NOT go to a file inside the data dir:
        // creating postgres.log there first makes the dir non-empty and
        // initdb refuses ("exists but is not empty" — the 0.1.5 bug on
        // the owner's PC). Log to the app data root instead.
        let init_log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(app_data.join("postgres-init.log"))
            .map_err(|e| format!("postgres init log: {e}"))?;
        let init_log_err = init_log.try_clone().map_err(|e| format!("postgres log clone: {e}"))?;
        let mut cmd = Command::new(&initdb);
        let status = no_window(&mut cmd)
            .args([
                "-D",
                &data_dir.to_string_lossy(),
                "-U",
                "postgres",
                "--auth=md5",
                "--encoding=UTF8",
                "--locale=C",
                &format!("--pwfile={}", pwfile.to_string_lossy()),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::from(init_log))
            .stderr(Stdio::from(init_log_err))
            .status()
            .map_err(|e| format!("initdb spawn: {e}"))?;
        let _ = std::fs::remove_file(&pwfile);
        if !status.success() {
            return Err(format!("initdb failed (exit {status}); see postgres setup in docs/tauri-scaffold.md"));
        }
        log("initdb done");
    }

    let port = pg_port();
    let mut cmd = Command::new(&pg_ctl);
    let status = no_window(&mut cmd)
        .args([
            "start",
            "-D",
            &data_dir.to_string_lossy(),
            "-l",
            &log_file.to_string_lossy(),
            "-o",
            &format!("-p {port} -c listen_addresses=127.0.0.1"),
            "-w",
            "-t",
            "30",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("pg_ctl start spawn: {e}"))?;
    if !status.success() {
        // Usually "already running" (previous session did not stop cleanly)
        // — pg_ctl start exits non-zero but the server may already be up.
        // The Node health check below is the real verdict; do not abort here.
        log("pg_ctl start exited non-zero (may already be running) — continuing to health check");
    } else {
        log(&format!("Postgres started on 127.0.0.1:{port}"));
    }
    state
        .sidecars
        .lock()
        .map_err(|e| format!("state lock: {e}"))?
        .pg_data_dir = Some(data_dir);
    Ok(())
}

fn stop_postgres(app: &AppHandle, state: &State<AppState>) {
    let data_dir = match state.sidecars.lock() {
        Ok(s) => s.pg_data_dir.clone(),
        Err(_) => None,
    };
    let Some(data_dir) = data_dir else { return };
    let pg_ctl = resource(app, "postgres/bin/pg_ctl.exe");
    if !pg_ctl.exists() {
        return;
    }
    log("Stopping Postgres (pg_ctl stop -m fast)");
    let mut cmd = Command::new(&pg_ctl);
    let _ = no_window(&mut cmd)
        .args(["stop", "-D", &data_dir.to_string_lossy(), "-m", "fast", "-t", "30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

// ---------------------------------------------------------------------------
// Database provisioning (first run: create DB + migrations + seed)
// ---------------------------------------------------------------------------

/// bcrypt hashes of the INITIAL owner credentials (email owner@kkr.local).
/// These are documented defaults the owner changes after first login —
/// the seed is ON CONFLICT DO NOTHING, so changed credentials survive.
const SEED_PW_HASH: &str = "$2b$10$VwXOhB.JueH9JApxTMfqqe.1OK/HQiiKHjLKlFRZLtMASIw9NOsXG";
const SEED_PIN_HASH: &str = "$2b$10$hQ1sz2YMNL1CM5EbJKdN3eGN0vPC1PzhPYPbBTDXgIhZpUaiHq4t.";

/// Run a psql query and capture stdout (trimmed). Superuser connection.
fn psql_query(app: &AppHandle, db: &str, sql: &str) -> Result<String, String> {
    let psql = resource(app, "postgres/bin/psql.exe");
    let password = pg_password(app)?;
    let mut cmd = Command::new(&psql);
    let output = no_window(&mut cmd)
        .args([
            "-h", "127.0.0.1",
            "-p", &pg_port().to_string(),
            "-U", "postgres",
            "-d", db,
            "-tAc", sql,
        ])
        .env("PGPASSWORD", &password)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("psql spawn: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "psql query failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Apply a SQL file with ON_ERROR_STOP=1; output goes to provision.log.
fn psql_apply(app: &AppHandle, db: &str, file: &PathBuf, vars: &[(&str, &str)]) -> Result<(), String> {
    let psql = resource(app, "postgres/bin/psql.exe");
    let password = pg_password(app)?;
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir(app).join("provision.log"))
        .map_err(|e| format!("provision log: {e}"))?;
    let log_err = log_file.try_clone().map_err(|e| format!("provision log clone: {e}"))?;
    let mut cmd = Command::new(&psql);
    no_window(&mut cmd);
    cmd.args([
        "-h", "127.0.0.1",
        "-p", &pg_port().to_string(),
        "-U", "postgres",
        "-d", db,
        "-v", "ON_ERROR_STOP=1",
        "-q",
    ]);
    for (k, v) in vars {
        cmd.args(["-v", &format!("{k}={v}")]);
    }
    let status = cmd
        .arg("-f")
        .arg(file)
        .env("PGPASSWORD", &password)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err))
        .status()
        .map_err(|e| format!("psql spawn: {e}"))?;
    if !status.success() {
        return Err(format!("psql failed on {} (exit {status}); see provision.log", file.display()));
    }
    Ok(())
}

/// Create the database if missing, apply unapplied migrations in numeric
/// order (same mechanism as the VPS provision script: skip versions in
/// _meta.schema_version), then apply the idempotent first-run seed.
fn provision_database(app: &AppHandle) -> Result<(), String> {
    let psql = resource(app, "postgres/bin/psql.exe");
    if !psql.exists() {
        log("psql not bundled — skipping database provisioning");
        return Ok(());
    }
    let db = pg_database();

    // Wait until Postgres accepts connections (pg_ctl -w usually covers
    // this, but a just-started cluster can still refuse briefly).
    // Auth failure breaks out immediately — retrying cannot fix a wrong
    // password, and the caller self-heals a stale cluster (see setup).
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match psql_query(app, "postgres", "SELECT 1") {
            Ok(_) => break,
            Err(e) => {
                if e.contains("password authentication failed") {
                    return Err(format!("Postgres auth failed: {e}"));
                }
                if Instant::now() >= deadline {
                    return Err(format!("Postgres did not accept connections: {e}"));
                }
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    }

    // Create the database if missing.
    let exists = psql_query(
        app,
        "postgres",
        &format!("SELECT 1 FROM pg_database WHERE datname = '{db}'"),
    )?;
    if exists != "1" {
        log(&format!("Creating database {db}"));
        psql_query(app, "postgres", &format!("CREATE DATABASE {db}"))?;
    }

    // Versions already applied (table missing on a fresh DB → none).
    let applied: std::collections::HashSet<i64> = psql_query(app, &db, "SELECT version FROM _meta.schema_version")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.trim().parse::<i64>().ok())
        .collect();

    // Migration files: numeric prefix, numeric order (like `sort -V`).
    let init_dir = resource(app, "db-init");
    let mut migrations: Vec<(i64, PathBuf)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&init_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !name.ends_with(".sql") {
                continue;
            }
            let prefix: String = name.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(ver) = prefix.parse::<i64>() {
                migrations.push((ver, path));
            }
        }
    }
    migrations.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    let total = migrations.len();
    let password = pg_password(app)?;
    let mut done = 0usize;
    for (ver, path) in &migrations {
        if applied.contains(ver) {
            continue;
        }
        done += 1;
        log(&format!("Applying migration {done} (version {ver}): {}", path.file_name().and_then(|n| n.to_str()).unwrap_or("")));
        psql_apply(app, &db, path, &[("pos_app_password", &password)])?;
    }
    if done > 0 {
        log(&format!("Migrations applied: {done} new of {total} total"));
    } else {
        log(&format!("Migrations up to date ({total} files, all applied)"));
    }

    // First-run seed (idempotent — safe on every start).
    let seed = init_dir.join("seed-first-run.sql");
    if seed.exists() {
        psql_apply(app, &db, &seed, &[("pw", SEED_PW_HASH), ("pin", SEED_PIN_HASH)])?;
        log("First-run seed applied (idempotent)");
    }
    // Seed supplement: data for the live-schema-parity columns and
    // tables (900_desktop_live_schema_parity.sql) that the main seed
    // could not carry. Idempotent UPDATEs/INSERTs — safe every start.
    let seed_extra = init_dir.join("seed-extra.sql");
    if seed_extra.exists() {
        psql_apply(app, &db, &seed_extra, &[])?;
        log("Seed supplement applied (idempotent)");
    }
    // Mark provisioning as proven-good. The stale-cluster self-heal in
    // setup only ever replaces a cluster WITHOUT this marker — a cluster
    // that once provisioned successfully may hold real business data and
    // is never touched automatically.
    let _ = std::fs::write(data_dir(app).join("provisioned.ok"), "ok\n");
    Ok(())
}

/// True once provisioning has succeeded at least once on this install.
fn provisioned_marker(app: &AppHandle) -> bool {
    data_dir(app).join("provisioned.ok").exists()
}

/// Self-heal for a cluster left behind by a broken earlier version
/// (e.g. 0.1.0 initialised Postgres without the app-managed password,
/// so every later version fails auth forever). Only called when
/// provisioning has NEVER succeeded here (no marker) — the data dir
/// cannot contain real business data. Backs the old dir up (rename,
/// never delete), then re-runs start_postgres for a fresh initdb.
fn reset_stale_cluster(app: &AppHandle, state: &State<AppState>) -> Result<(), String> {
    stop_postgres(app, state);
    std::thread::sleep(Duration::from_millis(500));
    let pg_dir = data_dir(app).join("postgres-data");
    if pg_dir.exists() {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let backup = data_dir(app).join(format!("postgres-data.bak-{secs}"));
        std::fs::rename(&pg_dir, &backup)
            .map_err(|e| format!("stale cluster backup rename: {e}"))?;
        log(&format!("Stale Postgres cluster backed up to {}", backup.display()));
    }
    start_postgres(app, state)
}

// ---------------------------------------------------------------------------
// Node sidecar (Next.js standalone server)
// ---------------------------------------------------------------------------

/// Writable media dir for menu photos: <data_dir>/media.
/// The POS serves photos from MEDIA_DIR/<tenant>/<file> and WRITES new
/// uploads there too (lib/media.ts storePhoto), so the dir must live in
/// the app data dir — the install dir is not a safe write target. The
/// installer bundles the live KKR photos under resources/media; copy
/// any missing ones in on start. Never overwrite: a photo the owner
/// changed on this till must survive app updates. Non-fatal throughout:
/// worst case the photos 404, exactly as before this existed.
fn ensure_media(app: &AppHandle) -> PathBuf {
    let media_dir = data_dir(app).join("media");
    let bundled = resource(app, "media");
    if bundled.is_dir() {
        let mut copied = 0usize;
        if let Ok(tenants) = std::fs::read_dir(&bundled) {
            for tenant in tenants.flatten() {
                let src_dir = tenant.path();
                if !src_dir.is_dir() {
                    continue;
                }
                let dst_dir = media_dir.join(tenant.file_name());
                let _ = std::fs::create_dir_all(&dst_dir);
                if let Ok(files) = std::fs::read_dir(&src_dir) {
                    for file in files.flatten() {
                        let dst = dst_dir.join(file.file_name());
                        if !dst.exists() && std::fs::copy(file.path(), &dst).is_ok() {
                            copied += 1;
                        }
                    }
                }
            }
        }
        if copied > 0 {
            log(&format!(
                "Copied {copied} bundled menu photos into {}",
                media_dir.display()
            ));
        }
    } else {
        log("No bundled media folder — menu photos will 404 until uploaded");
    }
    let _ = std::fs::create_dir_all(&media_dir);
    media_dir
}

fn start_node(app: &AppHandle, state: &State<AppState>) -> Result<(), String> {
    let node_exe = resource(app, "node/node.exe");
    // Full standalone tree is staged (deps in pos-server/node_modules);
    // the server entry keeps its monorepo path so Node resolution works.
    let server_js = resource(app, "pos-server/apps/app/server.js");
    if !node_exe.exists() || !server_js.exists() {
        return Err(format!(
            "Node sidecar missing: expected {} and {} (build the standalone server first — docs/build-windows.md)",
            node_exe.display(),
            server_js.display()
        ));
    }
    let port = pos_port();
    // App connects as pos_app (RLS applies — same as production);
    // DATABASE_URL (superuser) is for migrations/scripts only.
    let password = pg_password(app)?;
    let db_url_app = format!(
        "postgres://pos_app:{}@127.0.0.1:{}/{}",
        password,
        pg_port(),
        pg_database()
    );
    let db_url = format!(
        "postgres://postgres:{}@127.0.0.1:{}/{}",
        password,
        pg_port(),
        pg_database()
    );
    let secret = auth_secret(app)?;
    let publish_key = realtime_publish_key(app)?;
    // Menu photos: bundled live photos copied into the writable
    // app-data media dir; the POS serves + uploads from MEDIA_DIR.
    let media_dir = ensure_media(app);
    let pos_server_dir = resource(app, "pos-server/apps/app");
    let log_file = std::fs::File::create(data_dir(app).join("node-server.log"))
        .map_err(|e| format!("node log file: {e}"))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("node log clone: {e}"))?;
    let mut cmd = Command::new(&node_exe);
    let child = no_window(&mut cmd)
        .arg(&server_js)
        .current_dir(&pos_server_dir)
        .env("PORT", port.to_string())
        // Bind all interfaces so waiter tablets on the restaurant LAN
        // (same Wi-Fi/router, no internet needed) can open the POS at
        // http://<till-pc-ip>:3000. The Tauri window itself still uses
        // 127.0.0.1. Windows Firewall asks once on first run — Allow it.
        .env("HOSTNAME", "0.0.0.0")
        .env("NODE_ENV", "production")
        .env("DATABASE_URL", &db_url)
        .env("DATABASE_URL_APP", &db_url_app)
        .env("AUTH_SECRET", &secret)
        // Realtime doorbell: publish to the LOCAL realtime sidecar
        // (the code default http://realtime:4000 is Docker DNS and
        // does not exist on a desktop install).
        .env("REALTIME_URL", format!("http://127.0.0.1:{}", realtime_port()))
        .env("REALTIME_PUBLISH_KEY", &publish_key)
        .env("MEDIA_DIR", &media_dir)
        .env("TZ", "Asia/Karachi")
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err))
        .spawn()
        .map_err(|e| format!("node sidecar spawn: {e}"))?;
    log(&format!("Node sidecar started (pid {:?}) on 127.0.0.1:{port}", child.id()));
    state
        .sidecars
        .lock()
        .map_err(|e| format!("state lock: {e}"))?
        .node = Some(child);
    Ok(())
}

// ---------------------------------------------------------------------------
// Realtime sidecar (Socket.IO doorbell — apps/realtime in the POS repo)
// ---------------------------------------------------------------------------

/// Start the realtime server so the UI socket connects locally and the
/// pill reads "Live" instead of "Reconnecting" forever (owner, Nov 27:
/// v0.1.20 shipped without it — Orders showed Reconnecting on every
/// tab). Plain Node + socket.io, no DB/Redis: the POS server publishes
/// events to it over HTTP (REALTIME_URL, set in start_node) and it fans
/// them out to the tenant room. Production runs it as the `realtime`
/// compose service on :4000 with only PORT + REALTIME_PUBLISH_KEY set —
/// mirrored here. Non-fatal by design (like AsanPrint): a dead
/// realtime must never stop the till — screens fall back to the 30 s
/// poll. Binds all interfaces (server.js listens on PORT with no host)
/// so LAN tablets can connect too.
fn start_realtime(app: &AppHandle, state: &State<AppState>) {
    let node_exe = resource(app, "node/node.exe");
    let server_js = resource(app, "realtime/server.js");
    if !node_exe.exists() || !server_js.exists() {
        log("Realtime sidecar not bundled — skipping (UI falls back to polling)");
        return;
    }
    let publish_key = match realtime_publish_key(app) {
        Ok(k) => k,
        Err(e) => {
            log(&format!("Realtime publish key failed ({e}) — continuing without realtime"));
            return;
        }
    };
    let log_file = match std::fs::File::create(data_dir(app).join("realtime.log")) {
        Ok(f) => f,
        Err(e) => {
            log(&format!("Realtime log file failed ({e}) — continuing without realtime"));
            return;
        }
    };
    let log_err = match log_file.try_clone() {
        Ok(f) => f,
        Err(e) => {
            log(&format!("Realtime log clone failed ({e}) — continuing without realtime"));
            return;
        }
    };
    let port = realtime_port();
    let realtime_dir = resource(app, "realtime");
    let mut cmd = Command::new(&node_exe);
    match no_window(&mut cmd)
        .arg(&server_js)
        .current_dir(&realtime_dir)
        .env("PORT", port.to_string())
        .env("NODE_ENV", "production")
        .env("REALTIME_PUBLISH_KEY", &publish_key)
        .env("TZ", "Asia/Karachi")
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err))
        .spawn()
    {
        Ok(child) => {
            log(&format!("Realtime sidecar started (pid {:?}) on :{port}", child.id()));
            if let Ok(mut s) = state.sidecars.lock() {
                s.realtime = Some(child);
            }
        }
        Err(e) => log(&format!("Realtime spawn failed ({e}) — continuing without it")),
    }
}

// ---------------------------------------------------------------------------
// Tablet discovery responder (UDP broadcast on the LAN)
// ---------------------------------------------------------------------------

/// UDP port tablets broadcast to when looking for the till.
fn discovery_port() -> u16 {
    std::env::var("KKR_DISCOVERY_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(47474)
}

/// Magic probe string a tablet broadcasts; anything else is ignored.
const DISCOVERY_PROBE: &str = "KKR-TILL-DISCOVER";

/// Answer tablet discovery probes so a tablet never needs a manually
/// typed address again (owner, Nov 27: "tablet hmesha auto permanent
/// connect rhyn chahye — tablet on off hon, pc on off ho phr b
/// permanent connect rhyn"; standing Nov 23 rule: if the router gives
/// this PC a new IP, the tablet must find the till by itself — no
/// re-scan, no re-pairing). A tablet broadcasts DISCOVERY_PROBE to
/// UDP :47474; we reply "KKR-TILL-HERE:<pos_port>" to the sender,
/// which then connects to http://<this PC's IP>:<pos_port>. Pure std
/// thread, no child process (so no no_window needed), non-fatal: a
/// bind failure only means tablets fall back to the saved address.
/// The thread lives for the process lifetime; process exit ends it.
/// Note: UDP broadcast does not cross NAT/router boundaries —
/// same-subnet LAN is the supported case.
fn start_discovery_responder() {
    let port = discovery_port();
    std::thread::spawn(move || {
        let socket = match std::net::UdpSocket::bind(("0.0.0.0", port)) {
            Ok(s) => s,
            Err(e) => {
                log(&format!(
                    "Discovery responder could not bind UDP :{port} ({e}) — tablets will use the saved address"
                ));
                return;
            }
        };
        log(&format!(
            "Discovery responder listening on UDP :{port} — tablets find this till automatically"
        ));
        let reply = format!("KKR-TILL-HERE:{}", pos_port());
        let mut buf = [0u8; 256];
        loop {
            match socket.recv_from(&mut buf) {
                Ok((n, src)) => {
                    let msg = String::from_utf8_lossy(&buf[..n]);
                    if msg.trim() == DISCOVERY_PROBE {
                        let _ = socket.send_to(reply.as_bytes(), src);
                    }
                }
                Err(_) => {
                    // Windows surfaces ICMP port-unreachable from a
                    // previous send as a recv error (WSAECONNRESET) —
                    // that must not kill the responder. Brief pause
                    // (no hot loop, no log spam) and keep listening.
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
    });
}

/// Block (up to `timeout`) until something answers on 127.0.0.1:pos_port().
fn wait_for_pos_server(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    let addr = format!("127.0.0.1:{}", pos_port());
    while Instant::now() < deadline {
        if TcpStream::connect(&addr).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

// ---------------------------------------------------------------------------
// AsanHub / AsanPrint sidecar (optional — only if bundled)
// ---------------------------------------------------------------------------

fn start_asanprint(app: &AppHandle, state: &State<AppState>) {
    let exe = resource(app, "asanprint/AsanPrint.exe");
    if !exe.exists() {
        log("AsanPrint sidecar not bundled — skipping (printing falls back to the browser print dialog)");
        return;
    }
    // AsanPrint: hub on :8081 (LAN), print bridge on :8080 (loopback).
    // It self-manages its tray icon / firewall rules on first run.
    let mut cmd = Command::new(&exe);
    match no_window(&mut cmd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => {
            log(&format!("AsanPrint sidecar started (pid {:?})", child.id()));
            if let Ok(mut s) = state.sidecars.lock() {
                s.asanprint = Some(child);
            }
        }
        Err(e) => log(&format!("AsanPrint spawn failed ({e}) — continuing without it")),
    }
}

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

fn shutdown_sidecars(app: &AppHandle) {
    let state: State<AppState> = app.state();
    if let Ok(mut s) = state.sidecars.lock() {
        if let Some(mut child) = s.node.take() {
            log("Stopping Node sidecar");
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(mut child) = s.realtime.take() {
            log("Stopping Realtime sidecar");
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(mut child) = s.asanprint.take() {
            log("Stopping AsanPrint sidecar");
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    stop_postgres(app, &state);
}

// ---------------------------------------------------------------------------
// Commands (called from the POS UI)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SyncState {
    /// ISO-8601 timestamp of the last successful sync to staging.
    #[serde(default)]
    last_synced: Option<String>,
}

/// Last successful sync time, e.g. "2026-11-25T04:30:00+05:00".
/// Reads %APPDATA%/com.asantech.kkr-desktop/sync-state.json (written by the sync
/// engine). Returns None when no sync has ever completed or the file is
/// missing/unreadable — the UI shows "Abhi tak sync nahi hua" in that case.
// ---------------------------------------------------------------------------
// License lock (owner, Nov 27): one setup must run in ONE place. Copying the
// setup file to another PC generates a NEW install id there, which needs a
// NEW key — so a copied app cannot be used elsewhere. 30-day trial from
// first run, then a key is required. Keys are MONTHLY single-use serials
// (owner, Nov 27 evening): each key grants 30 days, renewal extends from
// the current expiry so no paid day is lost, and an old key can never be
// re-entered. Keys are generated by AsanTech from the machine code shown
// on the activation page / Settings license card (keygen stays local,
// never committed). The lock itself lives in the POS: after login, an
// expired app shows the "Activate key" page over everything (injected by
// scripts/patch-license.mjs); sidecars always start so the user can log
// in and reach that page or the Settings renewal.
// ---------------------------------------------------------------------------

const LICENSE_SECRET: &str = "8fde0b48015c818b26bab1d465ebf1842b61c1375bb9e8bd7d9132f0b571fec7";
const TRIAL_DAYS: u64 = 30;
const KEY_DAYS: u64 = 30;
const DAY_SECS: u64 = 24 * 60 * 60;

fn grouped4(s: &str) -> String {
    s.as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-")
}

fn install_id(app: &AppHandle) -> String {
    let dir = data_dir(app);
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("install-id.txt");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let existing = existing.trim().to_string();
        if !existing.is_empty() {
            return existing;
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mut x = nanos ^ (pid << 64) ^ 0x9e3779b97f4a7c15u128;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    let id = format!("{:016x}", (x as u64) ^ ((x >> 64) as u64));
    let _ = std::fs::write(&path, &id);
    id
}

fn machine_code(app: &AppHandle) -> String {
    grouped4(&install_id(app).to_uppercase())
}

fn expected_key_for_serial(app: &AppHandle, serial: u64) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(LICENSE_SECRET.as_bytes());
    h.update(install_id(app).as_bytes());
    h.update(b":");
    h.update(serial.to_string().as_bytes());
    let digest = h.finalize();
    let hex: String = digest.iter().map(|b| format!("{:02x}", b)).collect();
    grouped4(&hex[..16].to_uppercase())
}

fn normalize_key(k: &str) -> String {
    k.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_uppercase()
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn first_run_secs(app: &AppHandle) -> u64 {
    let dir = data_dir(app);
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("first-run.txt");
    match std::fs::read_to_string(&path) {
        Ok(s) => s.trim().parse().unwrap_or_else(|_| now_secs()),
        Err(_) => {
            let now = now_secs();
            let _ = std::fs::write(&path, now.to_string());
            now
        }
    }
}

/// (serial, expires-unix) from license.json, if present and parseable.
fn read_license(app: &AppHandle) -> Option<(u64, u64)> {
    let text = std::fs::read_to_string(data_dir(app).join("license.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let serial = v.get("serial")?.as_u64()?;
    let expires = v.get("expires")?.as_u64()?;
    Some((serial, expires))
}

struct LicenseState {
    status: &'static str, // "trial" | "active" | "locked"
    serial: u64,
    expires: u64, // unix secs; 0 when no key was ever activated
    trial_days_left: u64,
}

fn license_state(app: &AppHandle) -> LicenseState {
    let now = now_secs();
    let trial_end = first_run_secs(app) + TRIAL_DAYS * DAY_SECS;
    let (serial, expires) = read_license(app).unwrap_or((0, 0));
    if expires > now {
        return LicenseState {
            status: "active",
            serial,
            expires,
            trial_days_left: 0,
        };
    }
    if now < trial_end {
        return LicenseState {
            status: "trial",
            serial,
            expires,
            trial_days_left: (trial_end - now).div_ceil(DAY_SECS),
        };
    }
    LicenseState {
        status: "locked",
        serial,
        expires,
        trial_days_left: 0,
    }
}

fn license_ok(app: &AppHandle) -> bool {
    license_state(app).status != "locked"
}

fn license_info_json(app: &AppHandle) -> String {
    let st = license_state(app);
    serde_json::json!({
        "status": st.status,
        "machine_code": machine_code(app),
        "serial": st.serial,
        "expires": st.expires,
        "trial_days_left": st.trial_days_left,
    })
    .to_string()
}

/// Full license picture for the POS (activation page + Settings
/// license card): status, machine code, current key serial, expiry
/// (unix secs) and trial days left, as one JSON string.
#[tauri::command]
fn get_license_info(app: AppHandle) -> String {
    license_info_json(&app)
}

#[tauri::command]
fn get_license_status(app: AppHandle) -> String {
    if license_ok(&app) {
        "ok".to_string()
    } else {
        format!("locked:{}", machine_code(&app))
    }
}

/// Activate a monthly key. Keys are single-use serials: the entered
/// key is matched against the next 24 serials after the last used
/// one (so AsanTech can issue ahead). On a match the key grants 30
/// days from whichever is later — now, the current key's expiry, or
/// the trial end — so renewal never loses paid days. Returns the
/// new license info JSON; the POS unblocks without a restart.
#[tauri::command]
fn activate_license(app: AppHandle, key: String) -> Result<String, String> {
    let now = now_secs();
    let (last_serial, cur_expires) = read_license(&app).unwrap_or((0, 0));
    let entered = normalize_key(&key);
    for serial in (last_serial + 1)..=(last_serial + 24) {
        if entered == normalize_key(&expected_key_for_serial(&app, serial)) {
            let trial_end = first_run_secs(&app) + TRIAL_DAYS * DAY_SECS;
            let base = now.max(cur_expires).max(trial_end);
            let expires = base + KEY_DAYS * DAY_SECS;
            let body = serde_json::json!({ "serial": serial, "expires": expires }).to_string();
            std::fs::write(data_dir(&app).join("license.json"), body)
                .map_err(|e| e.to_string())?;
            log(&format!("License activated: serial {serial}, +30 days"));
            return Ok(license_info_json(&app));
        }
    }
    Err("Invalid license key".to_string())
}

#[tauri::command]
fn get_last_synced(app: AppHandle) -> Option<String> {
    let path = sync_state_path(&app);
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .read_to_string(&mut text)
        .ok()?;
    let state: SyncState = serde_json::from_str(&text).ok()?;
    state.last_synced
}

/// Opens the sync-state file with its default viewer (Notepad on Windows),
/// so the owner/cashier can see the last sync record in plain text.
#[tauri::command]
fn open_sync_status(app: AppHandle) -> Result<(), String> {
    let path = sync_state_path(&app);
    if !path.exists() {
        return Err(format!(
            "Sync state file not found yet (no sync has run): {}",
            path.display()
        ));
    }
    app.shell()
        .open(path.to_string_lossy().to_string(), None)
        .map_err(|e| format!("open sync status: {e}"))
}

/// App version shown in the POS sidebar footer (desktop only).
/// Owner numbering starts at 2.27 (Nov 27) — show "2.27", not the
/// semver "2.27.0" (a trailing ".0" is trimmed for display only).
#[tauri::command]
fn get_app_version() -> String {
    let v = env!("CARGO_PKG_VERSION");
    v.strip_suffix(".0").unwrap_or(v).to_string()
}

/// Till address for the tablet QR pairing (owner, Nov 28: mobiles
/// must NOT type the till address — the desktop shows a QR, the
/// tablet app scans it and connects). Returns "http://<lan-ip>:<port>"
/// using the primary LAN IPv4 (UDP-connect trick: connect() on a UDP
/// socket sends nothing, it only picks the outbound interface).
/// Falls back to 127.0.0.1 if no LAN interface is up.
#[tauri::command]
fn get_till_address() -> String {
    let ip = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| {
            s.connect("8.8.8.8:80")?;
            s.local_addr()
        })
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());
    format!("http://{}:{}", ip, pos_port())
}

/// Passive update check for the sidebar badge (owner, Nov 28):
/// asks the update feed whether a newer version exists WITHOUT
/// downloading or installing anything. Returns "available:<v>",
/// "none", or "error:<msg>". The Update button shows a badge when
/// an update is waiting; installing still takes the explicit
/// check_update_now click.
#[tauri::command]
async fn check_update_available(app: AppHandle) -> String {
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => return format!("error:{e}"),
    };
    match updater.check().await {
        Ok(Some(update)) => format!("available:{}", update.version),
        Ok(None) => "none".to_string(),
        Err(e) => format!("error:{e}"),
    }
}

/// Manual "Update" button (POS sidebar footer, owner/manager only):
/// check the update feed now. Returns "latest" or "error:<msg>".
/// If a newer signed version exists it is downloaded + installed
/// and the app restarts into it (this command never returns in
/// that case). Emits "update-status" events so the UI can show
/// progress: "checking", "found:<version>", "latest", "error:<msg>".
/// Sidecars are stopped cleanly before the installer takes over —
/// unlike the startup check (which runs before sidecars start), a
/// manual update happens mid-session and must not orphan Postgres.
#[tauri::command]
async fn check_update_now(app: AppHandle) -> String {
    use tauri::Emitter;
    let _ = app.emit("update-status", "checking");
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            let msg = format!("error:{e}");
            let _ = app.emit("update-status", &msg);
            return msg;
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            log(&format!("Manual update check: {version} available — installing"));
            let _ = app.emit("update-status", &format!("found:{version}"));
            match update.download_and_install(|_, _| {}, || {}).await {
                Ok(()) => {
                    log("Manual update installed — stopping sidecars, exiting for the installer");
                    shutdown_sidecars(&app);
                    std::process::exit(0);
                }
                Err(e) => {
                    let msg = format!("error:{e}");
                    let _ = app.emit("update-status", &msg);
                    msg
                }
            }
        }
        Ok(None) => {
            let _ = app.emit("update-status", "latest");
            "latest".to_string()
        }
        Err(e) => {
            let msg = format!("error:{e}");
            let _ = app.emit("update-status", &msg);
            msg
        }
    }
}

// ---------------------------------------------------------------------------
// App entry
// ---------------------------------------------------------------------------

fn main() {
    let builder = tauri::Builder::default()
        // One instance only: a second launch must focus the running app,
        // never start a second set of sidecars (the second Node dies with
        // EADDRINUSE and its window shows "refused to connect" — owner's
        // 0.1.8 logs, Nov 26).
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            sidecars: Mutex::new(Sidecars::default()),
        })
        .invoke_handler(tauri::generate_handler![get_last_synced, open_sync_status, get_license_status, get_license_info, activate_license, get_app_version, check_update_now, check_update_available, get_till_address])
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = LOG_FILE.set(data_dir(&handle).join("sidecars.log"));
            // Sidecars start on a background thread so the window can still
            // appear if a sidecar is slow; the window stays hidden until
            // the POS server answers (see below).
            std::thread::spawn(move || {
                let state: State<AppState> = handle.state();
                // Update check first: if a new version installs, this
                // process exits and the installer relaunches the app —
                // sidecars must not start underneath an update.
                check_and_install_update(&handle);
                // License lock (owner, Nov 27 evening): the lock lives
                // in the POS now — after login, an expired app shows
                // the "Activate key" page over everything, and the
                // monthly key is renewed from Settings. Sidecars
                // therefore ALWAYS start, even when locked, so the
                // user can log in and reach the activation page.
                if !license_ok(&handle) {
                    log("License expired — POS will show the Activate key page after login");
                }
                // Tablets find this till by UDP broadcast — start the
                // responder immediately (it is independent of the
                // sidecars) so a tablet can discover the till even
                // while first-run provisioning is still running; the
                // tablet's own retry loop covers the wait for Node.
                start_discovery_responder();
                if let Err(e) = start_postgres(&handle, &state) {
                    log(&format!("Postgres sidecar failed: {e}"));
                }
                if let Err(e) = provision_database(&handle) {
                    log(&format!("Database provisioning failed: {e}"));
                    // Stale-cluster self-heal: auth failure + never
                    // provisioned here → the cluster predates the
                    // app-managed password. Back it up and re-init once.
                    if e.contains("password authentication failed") && !provisioned_marker(&handle) {
                        log("Auth failed on a never-provisioned cluster — resetting it (backup kept)");
                        match reset_stale_cluster(&handle, &state)
                            .and_then(|_| provision_database(&handle))
                        {
                            Ok(()) => log("Stale-cluster reset succeeded — database provisioned"),
                            Err(e2) => log(&format!("Stale-cluster reset failed: {e2}")),
                        }
                    }
                }
                if let Err(e) = start_node(&handle, &state) {
                    log(&format!("Node sidecar failed: {e}"));
                }
                start_realtime(&handle, &state);
                start_asanprint(&handle, &state);

                // Wait up to 300s for the POS server (first run applies
                // 136 migrations before Node even starts), then show the
                // window. On timeout we still show it and keep retrying
                // the navigation in the background — the logs explain
                // which step failed (sidecars.log / provision.log /
                // node-server.log in the data dir).
                let ready = wait_for_pos_server(Duration::from_secs(300));
                if ready {
                    log("POS server is up — showing window");
                } else {
                    log("POS server did not answer within 300s — showing window anyway, will keep retrying");
                }
                if let Some(window) = handle.get_webview_window("main") {
                    if ready {
                        if let Ok(url) =
                            format!("http://127.0.0.1:{}/login", pos_port()).parse::<tauri::Url>()
                        {
                            let _ = window.navigate(url);
                        }
                    } else {
                        // Never navigate to a dead URL (browser error page).
                        // Stay on the splash and say plainly what to send.
                        let _ = window.eval(
                            "var el=document.getElementById('status');\
                             if(el){el.textContent='App start nahi ho saki. Ye file bhejein: %APPDATA%\\\\com.asantech.kkr-desktop\\\\sidecars.log';}\
                             var sp=document.querySelector('.spin'); if(sp){sp.style.display='none';}",
                        );
                    }
                    let _ = window.show();
                }
                if !ready {
                    // Late-start recovery: if the server comes up after
                    // the timeout, navigate again so the cashier is not
                    // stuck on the browser error page.
                    if wait_for_pos_server(Duration::from_secs(600)) {
                        log("POS server came up late — navigating to login");
                        if let Some(window) = handle.get_webview_window("main") {
                            if let Ok(url) =
                                format!("http://127.0.0.1:{}/login", pos_port()).parse::<tauri::Url>()
                            {
                                let _ = window.navigate(url);
                            }
                        }
                    }
                }
            });
            Ok(())
        });

    // Run-loop form (not builder.run) so we get RunEvent::Exit and can
    // stop every sidecar before the process ends.
    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building KKR Desktop POS");
    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            shutdown_sidecars(app_handle);
        }
    });
}
