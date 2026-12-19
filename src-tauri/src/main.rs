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
//      Closing the window does NOT exit (owner, Nov 29): it hides to
//      the system tray and every sidecar keeps running, so tablets
//      keep working while the PC is on. Only the tray menu's Exit
//      (or an update install) ends the process.
//   4. Exposes two commands to the UI:
//        get_last_synced  — reads %APPDATA%/com.asantech.kkr-desktop/sync-state.json
//        open_sync_status — opens that file with its default viewer.
//
// Everything is local: no network call is made by this shell except the
// localhost health probe, the Tauri updater check (opt-in, see
// tauri.conf.json), answering tablet discovery probes on the LAN
// (UDP :47474 — tablets find this till automatically, even after the
// router changes this PC's IP) plus a 5-second UDP broadcast
// announcement carrying this till's stable install identity, and
// the background Server Sync engine (ON by default, Live the
// default target — owner, Nov 30 2026; the owner can switch it
// off or repoint it in Server Sync settings) copying records to
// the ONE subdomain in the settings. The restaurant never depends
// on that subdomain: all work happens offline on this PC; the copy
// exists for the AsanAI agent's record answers + backup.
//
// App mode (owner, Nov 30 2026): the owner's SECOND PC must work
// on the SAME data as the till PC — manager Maroof logs in there,
// adds stock, and the cashier's sales on the till minus that same
// stock. One database (the till PC's) means the second PC runs NO
// local Postgres/Node at all: in "client" mode this shell starts
// no sidecars and simply loads the till PC's POS over the LAN
// (http://<till-host>:3000), exactly like a tablet. The mode lives
// in app-mode.json; existing installs default to "till" silently,
// a fresh install is asked once on the splash, and the choice can
// be changed later from POS Settings ("This PC" card). Pairing
// reuses the tablet discovery protocol (UDP :47474, till identity
// = install-id), so a router IP change heals with no re-pairing.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hasher},
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs, UdpSocket},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};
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

/// Suppress Windows OS error dialogs for this process and its
/// children (owner, Nov 29 2026 — item 40): during Windows
/// session teardown a sidecar that fails to start (pg_ctl.exe,
/// 0xc0000142 DLL init failure) made Windows show an
/// "Application Error" dialog and flag this app as preventing
/// shutdown. With these modes set, a failing child simply
/// exits — no dialog, no block. Children inherit the mode.
#[cfg(windows)]
fn suppress_error_dialogs() {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetErrorMode(mode: u32) -> u32;
    }
    const SEM_FAILCRITICALERRORS: u32 = 0x0001;
    const SEM_NOGPFAULTERRORBOX: u32 = 0x0002;
    const SEM_NOOPENFILEERRORBOX: u32 = 0x8000;
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    }
}

#[cfg(not(windows))]
fn suppress_error_dialogs() {}

/// Last-resort Postgres stop without spawning pg_ctl (item 40):
/// terminate the postmaster directly by the PID in
/// postmaster.pid. Used when pg_ctl cannot even start (Windows
/// session teardown) or does not finish in time. Postgres is
/// crash-safe — it recovers via WAL on next start, so a hard
/// kill at shutdown is acceptable and standard.
#[cfg(windows)]
fn terminate_postgres(data_dir: &PathBuf) {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            desired_access: u32,
            inherit_handle: i32,
            process_id: u32,
        ) -> *mut std::ffi::c_void;
        fn TerminateProcess(handle: *mut std::ffi::c_void, exit_code: u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    const PROCESS_TERMINATE: u32 = 0x0001;
    let pid_file = data_dir.join("postmaster.pid");
    let Ok(contents) = std::fs::read_to_string(&pid_file) else {
        return; // no server running — nothing to terminate
    };
    let Some(pid) = contents
        .lines()
        .next()
        .and_then(|line| line.trim().parse::<u32>().ok())
    else {
        return;
    };
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            TerminateProcess(handle, 1);
            CloseHandle(handle);
            log(&format!(
                "Postgres postmaster (pid {pid}) terminated directly (pg_ctl unavailable)"
            ));
        }
    }
}

#[cfg(not(windows))]
fn terminate_postgres(_data_dir: &PathBuf) {}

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

/// Port the bundled Postgres listens on. Deliberately NOT the standard
/// 5432: a second PC may already run its own Postgres there, and a
/// foreign server on 5432 makes every psql call fail auth — the app
/// then starts with no database and nobody can log in (owner, Nov 29:
/// fresh install on a second PC, owner + manager login both dead).
/// 55432 matches the CI smoke test. Env KKR_PG_PORT still overrides.
fn pg_port() -> u16 {
    std::env::var("KKR_PG_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(55432)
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
    /// System-tray icon (owner, Nov 29): closing the window hides
    /// to the tray and the sidecars keep running, so tablets keep
    /// working while the PC is on. Held here so the icon is never
    /// dropped (dropping a TrayIcon removes it).
    tray: Mutex<Option<TrayIcon>>,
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

/// Permanent update-open fix (owner, Dec 12 2026 night: "update m
/// permanent solution set kr k do" — after an Update the app must
/// open straight to login/till; no error screen, no manual
/// Reload/Exit/cache-delete ever).
///
/// The WebView profile survives updates, so the previous build's
/// service worker + Cache Storage can replay a stale document
/// whose chunks the new server no longer has — the 2.55/2.56
/// open failure. The shell knows its own version: on the first
/// start after a version change (including the first start of a
/// build that predates this marker), clear ALL browsing data
/// BEFORE any navigation, so no stale document, worker, or chunk
/// can ever be served. The cost is one fresh login after each
/// update — the owner's bar explicitly allows landing on login.
/// Business data (database, license, settings, sync state) lives
/// outside the WebView profile and is untouched. Same version =
/// no clear, so daily opens keep the session and remembered
/// login. Patch #41 chunk recovery stays as the safety net.
fn should_clear_web_state(stored: Option<&str>, current: &str) -> bool {
    match stored {
        Some(v) => v.trim() != current,
        None => true,
    }
}

fn clear_web_state_on_version_change(app: &AppHandle) {
    let current = env!("CARGO_PKG_VERSION");
    let marker = data_dir(app).join("last-run-version.txt");
    let stored = std::fs::read_to_string(&marker).ok();
    if !should_clear_web_state(stored.as_deref(), current) {
        return;
    }
    log(&format!(
        "Version changed ({} -> {current}) — clearing WebView state so the app opens straight to login",
        stored.as_deref().map(str::trim).unwrap_or("unknown")
    ));
    if let Some(window) = app.get_webview_window("main") {
        if let Err(e) = window.clear_all_browsing_data() {
            log(&format!("WebView state clear failed (continuing): {e}"));
        }
    }
    let _ = std::fs::create_dir_all(data_dir(app));
    if let Err(e) = std::fs::write(&marker, current) {
        log(&format!("Could not record last-run version: {e}"));
    }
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
    let start_pg = || -> Result<std::process::ExitStatus, String> {
        let mut cmd = Command::new(&pg_ctl);
        no_window(&mut cmd)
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
            .map_err(|e| format!("pg_ctl start spawn: {e}"))
    };
    let status = start_pg()?;
    if !status.success() {
        // A postmaster left over from a crashed app instance holds the
        // data dir (and may listen on a different port than pg_port()
        // now returns — e.g. after the 5432→55432 default change).
        // Stop it and start fresh; single-instance means no other app
        // copy can be using this cluster.
        log("pg_ctl start exited non-zero — stopping any leftover postmaster and retrying");
        let mut stop_cmd = Command::new(&pg_ctl);
        let _ = no_window(&mut stop_cmd)
            .args(["stop", "-D", &data_dir.to_string_lossy(), "-m", "fast", "-t", "10"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let status2 = start_pg()?;
        if !status2.success() {
            // Still failing — the Node health check below is the real
            // verdict; do not abort here.
            log("pg_ctl start still failing after stop+retry — continuing to health check");
        } else {
            log(&format!("Postgres started on 127.0.0.1:{port} (after stop+retry)"));
        }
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
        terminate_postgres(&data_dir);
        return;
    }
    // Bounded graceful stop (item 40, owner Nov 29 2026): the
    // old `.status()` with `-t 30` could block Windows shutdown
    // for up to 30s, and during session teardown pg_ctl itself
    // failed to start (0xc0000142) and surfaced an OS dialog.
    // Now: spawn + poll with a short deadline; if pg_ctl cannot
    // start or does not finish in time, terminate the
    // postmaster directly (WAL recovery makes that safe). A
    // normal tray Exit still gets the graceful fast stop,
    // which completes in well under a second.
    log("Stopping Postgres (pg_ctl stop -m fast, bounded)");
    let mut cmd = Command::new(&pg_ctl);
    let spawned = no_window(&mut cmd)
        .args(["stop", "-D", &data_dir.to_string_lossy(), "-m", "fast", "-t", "5"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match spawned {
        Ok(mut child) => {
            let deadline = Instant::now() + Duration::from_secs(6);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => return, // stopped (or was not running)
                    Ok(None) => {
                        if Instant::now() >= deadline {
                            log("pg_ctl stop timed out — terminating postmaster directly");
                            let _ = child.kill();
                            terminate_postgres(&data_dir);
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => {
                        terminate_postgres(&data_dir);
                        return;
                    }
                }
            }
        }
        Err(e) => {
            log(&format!(
                "pg_ctl could not start ({e}) — terminating postmaster directly"
            ));
            terminate_postgres(&data_dir);
        }
    }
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
/// `--single-transaction` (-1): the whole file lands or none of it does.
/// Without it, a kill mid-file (owner closes the app during the long
/// first run) leaves partial DDL behind — some files even record their
/// schema_version near the top — and every later launch then fails
/// re-applying ("relation already exists") or skips a half-applied
/// file, so the seed never runs and nobody can ever log in (proven
/// Nov 29). All bundled migrations are transaction-safe (no
/// CONCURRENTLY / VACUUM / top-level BEGIN-COMMIT).
fn psql_apply(app: &AppHandle, db: &str, file: &PathBuf, vars: &[(&str, &str)]) -> Result<(), String> {
    let psql = resource(app, "postgres/bin/psql.exe");
    let password = pg_password(app)?;
    let log_path = data_dir(app).join("provision.log");
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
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
        "-1",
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
        // Carry the actual SQL error into sidecars.log (the setup
        // thread logs this string) — "see provision.log" alone left
        // the owner with a login page that could never work and no
        // visible reason.
        let tail = std::fs::read_to_string(&log_path)
            .map(|s| {
                // Byte-slice on a char boundary (provision.log can
                // carry Urdu text — a mid-char slice would panic).
                let mut start = s.len().saturating_sub(1500);
                while start > 0 && !s.is_char_boundary(start) {
                    start -= 1;
                }
                s[start..].trim().replace('\n', " | ")
            })
            .unwrap_or_default();
        return Err(format!(
            "psql failed on {} (exit {status}); provision.log tail: {tail}",
            file.display()
        ));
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

    // First-run seed (idempotent — safe on every start). A MISSING seed
    // file is a packaging failure, not a skip: silently skipping it
    // used to mark provisioning good with zero users in the DB, so
    // login was impossible forever with no error anywhere (Nov 29).
    let seed = init_dir.join("seed-first-run.sql");
    if !seed.exists() {
        return Err(format!(
            "first-run seed missing from the installed package: {}",
            seed.display()
        ));
    }
    psql_apply(app, &db, &seed, &[("pw", SEED_PW_HASH), ("pin", SEED_PIN_HASH)])?;
    log("First-run seed applied (idempotent)");
    // Seed supplement: data for the live-schema-parity columns and
    // tables (900_desktop_live_schema_parity.sql) that the main seed
    // could not carry. Idempotent UPDATEs/INSERTs — safe every start.
    let seed_extra = init_dir.join("seed-extra.sql");
    if !seed_extra.exists() {
        return Err(format!(
            "seed supplement missing from the installed package: {}",
            seed_extra.display()
        ));
    }
    psql_apply(app, &db, &seed_extra, &[])?;
    log("Seed supplement applied (idempotent)");

    // Verify the install can actually log somebody in before calling
    // provisioning good (mirrors the CI smoke test's seeded-users
    // assert). Without this, any silent partial seed left the owner
    // staring at a login page that rejects every account.
    let creds = psql_query(
        app,
        &db,
        "SELECT count(*) FROM user_credentials WHERE password_hash IS NOT NULL",
    )?;
    let creds: i64 = creds.trim().parse().unwrap_or(0);
    if creds < 1 {
        return Err(
            "provisioning verification failed: no login credentials in the database after seed"
                .to_string(),
        );
    }
    log(&format!("Provisioning verified: {creds} login credentials present"));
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

/// True if a previous never-provisioned self-heal already backed a
/// cluster up (postgres-data.bak-<secs>) — the reset is one-shot.
fn stale_cluster_backup_exists(app: &AppHandle) -> bool {
    let dir = data_dir(app);
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with("postgres-data.bak-")
            {
                return true;
            }
        }
    }
    false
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
    // Data Reset backup (owner, Nov 29): the POS-side reset API
    // takes a pg_dump BEFORE any delete and refuses to run when
    // the backup fails. It needs the bundled postgres bin dir
    // (pg_dump.exe) and a writable backups folder in the app-data
    // dir — hand both over as env (no new Tauri command needed).
    let pg_bin_dir = resource(app, "postgres/bin");
    let backup_dir = data_dir(app).join("backups");
    let _ = std::fs::create_dir_all(&backup_dir);
    let pos_server_dir = resource(app, "pos-server/apps/app");
    // Append, never truncate (owner, Dec 3 2026): a supervisor
    // restart must not wipe the crash evidence of the previous
    // Node run — node-server.log is what the owner sends us.
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir(app).join("node-server.log"))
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
        .env("DESKTOP_PG_BIN", &pg_bin_dir)
        .env("DESKTOP_BACKUP_DIR", &backup_dir)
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
/// UDP :47474; we reply "KKR-TILL-HERE:<pos_port>:<install-id>" to
/// the sender, which then connects to http://<this PC's IP>:<pos_port>.
/// The install-id is this till's stable identity (owner, Nov 29:
/// auto-discovery by the till's IDENTITY, not a fixed address) — a
/// paired tablet only follows replies carrying its own till's id,
/// so an IP change heals to the SAME till even if another till
/// answers on the LAN. We also announce the same string by UDP
/// broadcast every few seconds so tablets can passively learn a
/// changed address. Pure std threads, no child process (so no
/// no_window needed), non-fatal: a bind failure only means tablets
/// fall back to the saved address. The threads live for the process
/// lifetime; process exit ends them. Note: UDP broadcast does not
/// cross NAT/router boundaries — same-subnet LAN is the supported
/// case.
fn start_discovery_responder(install_id: String) {
    let port = discovery_port();
    // Periodic broadcast announcement (owner, Nov 29): this till
    // announces itself on the LAN with its stable identity, so a
    // tablet whose stored address went stale (router gave this PC
    // a new IP) can find the same till again with no re-scan.
    {
        let announce = format!("KKR-TILL-HERE:{}:{}", pos_port(), install_id);
        std::thread::spawn(move || {
            let socket = match std::net::UdpSocket::bind(("0.0.0.0", 0)) {
                Ok(s) => s,
                Err(e) => {
                    log(&format!(
                        "Discovery announcer could not bind UDP ({e}) — probe replies still work"
                    ));
                    return;
                }
            };
            let _ = socket.set_broadcast(true);
            log(&format!(
                "Discovery announcer broadcasting on UDP :{port} every 5s — tablets track this till by identity"
            ));
            loop {
                let _ = socket.send_to(announce.as_bytes(), ("255.255.255.255", port));
                std::thread::sleep(Duration::from_secs(5));
            }
        });
    }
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
        let reply = format!("KKR-TILL-HERE:{}:{}", pos_port(), install_id);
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
// App mode — Till PC vs second PC (client) (owner, Nov 30 2026)
// ---------------------------------------------------------------------------
//
// The owner's second PC must work on the SAME data as the till PC:
// manager Maroof logs in there, adds stock, and the cashier's sales
// on the till minus that same stock. That needs ONE database — the
// till PC's. So this app has two modes:
//
//   "till"   — the current behaviour: local Postgres + Node sidecars
//              on this PC; tablets connect here.
//   "client" — NO local sidecars and NO local database. The window
//              loads the till PC's POS over the LAN
//              (http://<till-host>:3000), exactly like a tablet.
//              Login, stock, sales — everything is the till's data.
//
// The mode lives in app-mode.json in the data dir. Existing
// installs (no file, but a provisioned cluster/license present)
// default to "till" silently — their behaviour is untouched. A
// truly fresh install (no mode file, no cluster, no license) is
// asked once on the splash screen; the choice is saved forever
// and can be changed later from POS Settings ("This PC" card) or
// from the splash while the till is unreachable.
//
// Client pairing reuses the tablet discovery protocol: the till
// broadcasts "KKR-TILL-HERE:<port>:<install-id>" on UDP :47474 and
// answers "KKR-TILL-DISCOVER" probes. The client saves the till's
// install-id (its stable identity) + last known address, and
// follows the identity if the router gives the till a new IP —
// the same permanent-connection rule as the tablets. A manually
// typed/pasted address (e.g. the QR text) also works; the
// install-id is then learned from the till's announcements.

#[derive(Clone, Debug)]
struct AppMode {
    mode: String, // "till" | "client"
    till_host: String,
    till_port: u16,
    till_install_id: String,
}

impl AppMode {
    fn till() -> Self {
        AppMode {
            mode: "till".to_string(),
            till_host: String::new(),
            till_port: pos_port(),
            till_install_id: String::new(),
        }
    }

    fn is_client(&self) -> bool {
        self.mode == "client"
    }
}

fn app_mode_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("app-mode.json")
}

fn parse_app_mode(text: &str) -> Option<AppMode> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let mode = v.get("mode")?.as_str()?;
    if mode != "till" && mode != "client" {
        return None;
    }
    Some(AppMode {
        mode: mode.to_string(),
        till_host: v
            .get("till_host")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
        till_port: v
            .get("till_port")
            .and_then(|x| x.as_u64())
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .unwrap_or_else(pos_port),
        till_install_id: v
            .get("till_install_id")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

fn read_app_mode(app: &AppHandle) -> Option<AppMode> {
    let text = std::fs::read_to_string(app_mode_path(app)).ok()?;
    parse_app_mode(&text)
}

fn write_app_mode(app: &AppHandle, mode: &AppMode) -> Result<(), String> {
    let dir = data_dir(app);
    let _ = std::fs::create_dir_all(&dir);
    let body = serde_json::json!({
        "mode": mode.mode,
        "till_host": mode.till_host,
        "till_port": mode.till_port,
        "till_install_id": mode.till_install_id,
    })
    .to_string();
    std::fs::write(app_mode_path(app), body).map_err(|e| format!("app-mode.json write: {e}"))
}

/// True when this install has never run as a till: no provisioned
/// cluster, no Postgres data dir, no activated license. Mere
/// launches create install-id.txt / first-run.txt / sidecars.log,
/// so those deliberately do NOT count — an install that was opened
/// once and closed before choosing a mode is still fresh.
fn is_fresh_install(app: &AppHandle) -> bool {
    let dir = data_dir(app);
    !dir.join("provisioned.ok").exists()
        && !dir.join("postgres-data").exists()
        && !dir.join("license.json").exists()
}

/// Resolve the mode at startup. Returns (mode, needs_choice):
/// needs_choice is true only for a fresh install with no saved
/// mode — the splash asks once. An existing install with no mode
/// file (every install from before app modes existed) IS the till
/// PC: record that silently, behaviour untouched.
fn resolve_app_mode(app: &AppHandle) -> (AppMode, bool) {
    if let Some(m) = read_app_mode(app) {
        return (m, false);
    }
    if is_fresh_install(app) {
        return (AppMode::till(), true);
    }
    let m = AppMode::till();
    let _ = write_app_mode(app, &m);
    (m, false)
}

fn app_mode_json(app: &AppHandle) -> String {
    let configured = read_app_mode(app);
    let m = configured.clone().unwrap_or_else(AppMode::till);
    serde_json::json!({
        "mode": m.mode,
        "till_host": m.till_host,
        "till_port": m.till_port,
        "till_install_id": m.till_install_id,
        "fresh": is_fresh_install(app),
        "configured": configured.is_some(),
    })
    .to_string()
}

/// Parse a till address as typed/pasted by a human: "192.168.1.5",
/// "192.168.1.5:3000", "http://192.168.1.5:3000", or a full pasted
/// QR/login URL. Returns (host, port); port defaults to the POS
/// port. LAN IPv4 / simple hostnames only (same as the tablets).
fn parse_till_address(input: &str) -> Option<(String, u16)> {
    let mut s = input.trim().to_string();
    if s.is_empty() {
        return None;
    }
    if let Some(rest) = s
        .strip_prefix("http://")
        .or_else(|| s.strip_prefix("https://"))
    {
        s = rest.to_string();
    }
    if let Some(idx) = s.find('/') {
        s.truncate(idx);
    }
    if let Some(idx) = s.find('?') {
        s.truncate(idx);
    }
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let (host, port) = match s.rsplit_once(':') {
        Some((h, p)) => {
            if h.is_empty() || p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            (h.to_string(), p.parse::<u16>().ok()?)
        }
        None => (s.to_string(), pos_port()),
    };
    if host.is_empty() || host.chars().any(|c| c.is_whitespace()) || port == 0 {
        return None;
    }
    Some((host, port))
}

/// Parse one discovery announcement/reply: "KKR-TILL-HERE:<port>:<install-id>".
fn parse_discovery_reply(msg: &str) -> Option<(u16, String)> {
    let rest = msg.trim().strip_prefix("KKR-TILL-HERE:")?;
    let (port_s, id) = rest.split_once(':')?;
    let port: u16 = port_s.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((port, id.trim().to_string()))
}

/// Find tills on this LAN: broadcast the tablet discovery probe
/// and listen for replies + the tills' 5-second announcements for
/// up to `timeout`. Returns (host, port, install-id) per till.
/// Binds the discovery port itself (to hear announcements); if
/// that is taken, an ephemeral port still receives probe replies
/// (the till replies to the sender's address).
fn discover_tills_blocking(timeout: Duration) -> Vec<(String, u16, String)> {
    let port = discovery_port();
    let socket =
        match UdpSocket::bind(("0.0.0.0", port)).or_else(|_| UdpSocket::bind(("0.0.0.0", 0))) {
            Ok(s) => s,
            Err(e) => {
                log(&format!("Till discovery could not bind UDP ({e})"));
                return Vec::new();
            }
        };
    let _ = socket.set_broadcast(true);
    let _ = socket.set_read_timeout(Some(Duration::from_millis(300)));
    let deadline = Instant::now() + timeout;
    let mut found: Vec<(String, u16, String)> = Vec::new();
    let mut last_probe = Instant::now() - Duration::from_secs(1);
    let mut buf = [0u8; 256];
    while Instant::now() < deadline {
        if last_probe.elapsed() >= Duration::from_millis(700) {
            let _ = socket.send_to(DISCOVERY_PROBE.as_bytes(), ("255.255.255.255", port));
            last_probe = Instant::now();
        }
        match socket.recv_from(&mut buf) {
            Ok((n, src)) => {
                let msg = String::from_utf8_lossy(&buf[..n]);
                if let Some((p, id)) = parse_discovery_reply(&msg) {
                    let host = src.ip().to_string();
                    if !found
                        .iter()
                        .any(|(h, pp, i)| *h == host && *pp == p && *i == id)
                    {
                        found.push((host, p, id));
                    }
                }
            }
            Err(_) => {
                // Read-timeout tick, or Windows surfacing an ICMP
                // port-unreachable as WSAECONNRESET — keep listening.
            }
        }
    }
    found
}

/// True when the till's POS answers HTTP 200 on /login at host:port.
/// A plain TCP connect is not enough (any service could hold the
/// port) — the login page is the POS's own proof of life.
fn check_till_http(host: &str, port: u16, timeout: Duration) -> bool {
    let addr = match format!("{host}:{port}").to_socket_addrs() {
        Ok(mut it) => match it.next() {
            Some(a) => a,
            None => return false,
        },
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, timeout) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req = format!("GET /login HTTP/1.0\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    match stream.read(&mut buf) {
        Ok(n) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
        }
        _ => false,
    }
}

/// Current app mode as JSON (splash + POS Settings "This PC" card).
#[tauri::command]
fn get_app_mode(app: AppHandle) -> String {
    app_mode_json(&app)
}

/// Save the app mode. With restart=true the app relaunches into
/// the new mode at once (mode switches from Settings); with
/// restart=false only the file is updated (fresh-install choice —
/// the parked startup thread picks it up — and till-address
/// healing while the POS page is already loaded).
#[tauri::command]
fn set_app_mode(
    app: AppHandle,
    mode: String,
    till_host: Option<String>,
    till_port: Option<u16>,
    till_install_id: Option<String>,
    restart: Option<bool>,
) -> Result<String, String> {
    let mode = mode.trim().to_lowercase();
    if mode != "till" && mode != "client" {
        return Err(format!("unknown mode: {mode}"));
    }
    let mut m = AppMode {
        mode: mode.clone(),
        till_host: String::new(),
        till_port: pos_port(),
        till_install_id: String::new(),
    };
    if mode == "client" {
        if let Some(raw) = till_host
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let (host, port) =
                parse_till_address(raw).ok_or_else(|| format!("bad till address: {raw}"))?;
            m.till_host = host;
            m.till_port = till_port.filter(|p| *p > 0).unwrap_or(port);
        } else if let Some(p) = till_port.filter(|p| *p > 0) {
            m.till_port = p;
        }
        m.till_install_id = till_install_id.unwrap_or_default().trim().to_string();
    }
    write_app_mode(&app, &m)?;
    log(&format!(
        "App mode set to {} (till {}:{}, id {})",
        m.mode, m.till_host, m.till_port, m.till_install_id
    ));
    if restart.unwrap_or(false) {
        app.restart();
    }
    Ok("saved".to_string())
}

/// Tills found on this LAN right now, as a JSON array of
/// {host, port, install_id} (splash pairing screen).
#[tauri::command]
async fn discover_tills() -> String {
    let found = tauri::async_runtime::spawn_blocking(|| {
        discover_tills_blocking(Duration::from_millis(2500))
    })
    .await
    .unwrap_or_default();
    let list: Vec<serde_json::Value> = found
        .into_iter()
        .map(|(host, port, id)| serde_json::json!({ "host": host, "port": port, "install_id": id }))
        .collect();
    serde_json::Value::Array(list).to_string()
}

/// "ok" when the till POS answers at host:port, else "error:...".
#[tauri::command]
async fn check_till_connection(host: String, port: Option<u16>) -> String {
    let (h, p) = match parse_till_address(&host) {
        Some((h, p)) => (h, port.filter(|x| *x > 0).unwrap_or(p)),
        None => return "error:bad_address".to_string(),
    };
    let ok = tauri::async_runtime::spawn_blocking(move || {
        check_till_http(&h, p, Duration::from_secs(3))
    })
    .await
    .unwrap_or(false);
    if ok {
        "ok".to_string()
    } else {
        "error:unreachable".to_string()
    }
}

/// Client-mode startup: no sidecars, no local database — show the
/// window (the splash connects to the till and navigates) and run
/// the identity watcher so a router IP change heals by itself.
fn run_client_mode(app: &AppHandle) {
    let mode = read_app_mode(app).unwrap_or_else(AppMode::till);
    log(&format!(
        "Second PC (client) mode — POS loads from the Till PC at {}:{} (no local database on this PC)",
        mode.till_host, mode.till_port
    ));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
    }
    // Identity watcher (the tablets' permanent-connection rule,
    // for this PC): if the saved address stops answering, look
    // for the SAME till (by install-id) at a new address and
    // follow it. Never navigates while the saved address works,
    // so a live session is never yanked.
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(15));
        let cur = match read_app_mode(&handle) {
            Some(m)
                if m.is_client() && !m.till_install_id.is_empty() && !m.till_host.is_empty() =>
            {
                m
            }
            _ => continue,
        };
        if check_till_http(&cur.till_host, cur.till_port, Duration::from_secs(2)) {
            continue;
        }
        for (host, port, id) in discover_tills_blocking(Duration::from_secs(2)) {
            if id == cur.till_install_id && (host != cur.till_host || port != cur.till_port) {
                let mut updated = cur.clone();
                updated.till_host = host.clone();
                updated.till_port = port;
                let _ = write_app_mode(&handle, &updated);
                log(&format!(
                    "Till PC found at a new address {host}:{port} (same till) — following it"
                ));
                if let Some(window) = handle.get_webview_window("main") {
                    if let Ok(url) = format!("http://{host}:{port}/login").parse::<tauri::Url>() {
                        let _ = window.navigate(url);
                    }
                }
                break;
            }
        }
    });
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
// Sidecar supervision (owner, Dec 3 2026: "tab connect ka issue ni ana
// chahye tha" — a tablet showed "site can't be reached" on 2.44).
//
// Until now the sidecars were spawned ONCE at startup and never
// watched: if the Node server (or realtime, or Postgres) died or
// hung while the app kept running, every tablet stayed disconnected
// until somebody restarted the whole app. This supervisor closes
// that hole:
//   - a dead child (try_wait) is restarted at once;
//   - a hung child (process alive, port not answering for ~30 s)
//     is killed and restarted;
//   - Postgres (no Child handle — pg_ctl daemonises) is probed by
//     TCP + `pg_ctl status` and restarted when it is down;
//   - restarts are backed off (max one per 10 s per sidecar) and
//     every restart is logged to sidecars.log;
//   - SHUTTING_DOWN (set by shutdown_sidecars) stops all
//     resurrection during exit / update install.
// It also holds the Windows "system required" execution state so
// the till PC never sleeps while the POS is running (a sleeping
// till disconnects every tablet; the screen may still turn off).
// ---------------------------------------------------------------------------

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// Keep the till PC awake while the POS runs (owner: tablets must
/// stay permanently connected — a sleeping till breaks that for
/// every tablet at once). ES_SYSTEM_REQUIRED prevents system
/// sleep; the display may still turn off. Called from the
/// supervisor thread, which lives for the process lifetime (the
/// execution state is held by the calling thread).
#[cfg(windows)]
fn prevent_system_sleep() {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }
    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    unsafe {
        SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
    }
}

#[cfg(not(windows))]
fn prevent_system_sleep() {}

/// True when something accepts a TCP connection on 127.0.0.1:port.
fn port_answers(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    match addr.to_socket_addrs() {
        Ok(mut it) => match it.next() {
            Some(sa) => TcpStream::connect_timeout(&sa, Duration::from_millis(800)).is_ok(),
            None => false,
        },
        Err(_) => false,
    }
}

/// True when an HTTP server on 127.0.0.1:port answers a request
/// with HTTP 200. A bare TCP connect succeeds even when a Node
/// event loop is wedged — the kernel completes the handshake
/// while the process never replies — so the Node and realtime
/// probes go further and require a real 200 status line. Any
/// other status (a 500 from a DB-dead /api/health, a 404 from a
/// wrong process squatting the port) counts as NOT answering:
/// bytes alone once let a wedged-database Node look healthy
/// forever because the probe hit the static /login page, which
/// answers 200 with the database dead (owner, Dec 4 2026: the
/// till screen went white while punching). Both probe targets
/// (/api/health on Node, /health on realtime) answer 200 only
/// when their whole path — including the database for Node —
/// actually works.
fn http_answers(port: u16, path: &str) -> bool {
    let addr = format!("127.0.0.1:{port}");
    let Ok(mut it) = addr.to_socket_addrs() else {
        return false;
    };
    let Some(sa) = it.next() else { return false };
    let Ok(mut stream) = TcpStream::connect_timeout(&sa, Duration::from_millis(800)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));
    let req = format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    match stream.read(&mut buf) {
        Ok(n) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            // "HTTP/1.1 200 OK" — status is the second token.
            head.split_whitespace().nth(1) == Some("200")
        }
        _ => false,
    }
}

enum ChildState {
    /// No child stored (never started, or already taken by shutdown).
    Missing,
    Alive,
    /// The child exited — the handle has been cleared.
    Dead,
}

/// Poll one stored child without blocking. A dead child's handle is
/// cleared so the caller can restart it.
fn poll_child(state: &State<AppState>, pick: fn(&mut Sidecars) -> &mut Option<Child>) -> ChildState {
    let Ok(mut s) = state.sidecars.lock() else {
        return ChildState::Missing;
    };
    let slot = pick(&mut s);
    match slot {
        None => ChildState::Missing,
        Some(child) => match child.try_wait() {
            Ok(Some(_status)) => {
                *slot = None;
                ChildState::Dead
            }
            Ok(None) => ChildState::Alive,
            Err(_) => ChildState::Alive, // cannot tell — never kill on a guess
        },
    }
}

/// Kill + reap one stored child (hung sidecar restart path).
fn kill_child(state: &State<AppState>, pick: fn(&mut Sidecars) -> &mut Option<Child>) {
    if let Ok(mut s) = state.sidecars.lock() {
        if let Some(mut child) = pick(&mut s).take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// True when `pg_ctl status` says the postmaster is running. Any
/// uncertainty (no data dir yet, pg_ctl missing, spawn failure)
/// answers true — the supervisor never touches Postgres on a guess.
fn postgres_running(app: &AppHandle, state: &State<AppState>) -> bool {
    let data_dir = match state.sidecars.lock() {
        Ok(s) => s.pg_data_dir.clone(),
        Err(_) => None,
    };
    let Some(data_dir) = data_dir else { return true };
    let pg_ctl = resource(app, "postgres/bin/pg_ctl.exe");
    if !pg_ctl.exists() {
        return true;
    }
    let mut cmd = Command::new(&pg_ctl);
    match no_window(&mut cmd)
        .args(["status", "-D", &data_dir.to_string_lossy()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(s) => s.success(),
        Err(_) => true,
    }
}

/// One supervisor pass over a Node-style child sidecar: restart it
/// when dead; kill + restart it when alive but its port has not
/// answered for `hang_limit` consecutive probes (past the grace
/// window after a (re)start). Returns the updated probe-failure
/// count, the last-restart instant, and whether this pass KILLED
/// a hung (alive-but-not-answering) child — the loop uses that
/// to tell a Node-only wedge apart from a database wedge (two
/// hang-kills in a row with no healthy probe between them means
/// a fresh Node still cannot reach the database).
fn supervise_child(
    state: &State<AppState>,
    pick: fn(&mut Sidecars) -> &mut Option<Child>,
    name: &str,
    port: u16,
    probe_path: &str,
    fail_count: u32,
    last_restart: Option<Instant>,
    started_at: Instant,
    restart_when_missing: bool,
    restart: &dyn Fn() -> bool,
) -> (u32, Option<Instant>, bool) {
    if SHUTTING_DOWN.load(Ordering::SeqCst) {
        return (fail_count, last_restart, false);
    }
    let backed_off = last_restart
        .map(|t| t.elapsed() < Duration::from_secs(10))
        .unwrap_or(false);
    match poll_child(state, pick) {
        ChildState::Dead => {
            if backed_off {
                return (0, last_restart, false);
            }
            log(&format!("Supervisor: {name} sidecar exited — restarting it"));
            if restart() {
                return (0, Some(Instant::now()), false);
            }
            return (fail_count, Some(Instant::now()), false);
        }
        ChildState::Missing => {
            // Node: a missing child means the startup spawn failed
            // — keep trying (backed off). Optional sidecars
            // (realtime) may legitimately be absent when not
            // bundled — leave those alone.
            if restart_when_missing && !backed_off {
                log(&format!("Supervisor: {name} sidecar not running — starting it"));
                if restart() {
                    return (0, Some(Instant::now()), false);
                }
                return (fail_count, Some(Instant::now()), false);
            }
            return (fail_count, last_restart, false);
        }
        ChildState::Alive => {}
    }
    // Alive: is it actually serving? A hung event loop keeps the
    // process but stops answering — tablets then time out exactly
    // as if it had died. HTTP-level probe (see http_answers).
    if http_answers(port, probe_path) {
        return (0, last_restart, false);
    }
    let fails = fail_count + 1;
    // Grace: never hang-kill during the first 90 s after the
    // supervisor starts or after a restart (slow first boot).
    let grace_until = last_restart
        .map(|t| t + Duration::from_secs(90))
        .unwrap_or(started_at + Duration::from_secs(90));
    if fails >= 6 && Instant::now() >= grace_until && !backed_off {
        log(&format!(
            "Supervisor: {name} sidecar not answering on :{port} for ~30s — restarting it"
        ));
        kill_child(state, pick);
        if restart() {
            return (0, Some(Instant::now()), true);
        }
        return (0, Some(Instant::now()), true);
    }
    (fails, last_restart, false)
}

/// Start the sidecar supervisor thread (till mode only). Runs for
/// the process lifetime; stops itself when SHUTTING_DOWN is set.
fn start_sidecar_supervisor(app: AppHandle) {
    std::thread::spawn(move || {
        // Hold the till PC awake from THIS thread (it never exits
        // while the POS runs).
        prevent_system_sleep();
        log("Supervisor: watching Node / realtime / Postgres / AsanPrint — a dead or hung sidecar restarts by itself; till PC will not sleep while the POS runs");
        let started_at = Instant::now();
        let mut node_fails = 0u32;
        let mut rt_fails = 0u32;
        let mut pg_fails = 0u32;
        let mut node_restart: Option<Instant> = None;
        let mut rt_restart: Option<Instant> = None;
        let mut pg_restart: Option<Instant> = None;
        let mut ap_restart: Option<Instant> = None;
        // Consecutive Node hang-kills with no healthy probe between
        // them. One hang-kill = Node itself wedged. Two in a row =
        // a FRESH Node still cannot answer /api/health, so the
        // wedge is downstream — the database (see the PG leg).
        let mut node_hang_kills = 0u32;
        loop {
            std::thread::sleep(Duration::from_secs(5));
            if SHUTTING_DOWN.load(Ordering::SeqCst) {
                return;
            }
            let state: State<AppState> = app.state();

            // Node (the POS server itself — tablets die without it).
            // Probe /api/health, NOT /login: /login is a static page
            // that answers 200 with the database dead, which once
            // left a punching-dead till looking healthy forever
            // (owner, Dec 4 2026). /api/health proves a real query
            // through the app pool came back.
            let (f, r, killed_hung) = supervise_child(
                &state,
                |s| &mut s.node,
                "Node",
                pos_port(),
                "/api/health",
                node_fails,
                node_restart,
                started_at,
                true,
                &|| match start_node(&app, &state) {
                    Ok(()) => true,
                    Err(e) => {
                        log(&format!("Supervisor: Node restart failed: {e}"));
                        false
                    }
                },
            );
            node_fails = f;
            node_restart = r;
            if killed_hung {
                node_hang_kills += 1;
            } else if node_fails == 0 {
                node_hang_kills = 0;
            }

            // Realtime (live updates; HTTP-truth masks a short
            // outage, but a dead realtime must still come back).
            let (f, r, _) = supervise_child(
                &state,
                |s| &mut s.realtime,
                "Realtime",
                realtime_port(),
                "/health",
                rt_fails,
                rt_restart,
                started_at,
                false,
                &|| {
                    start_realtime(&app, &state);
                    true
                },
            );
            rt_fails = f;
            rt_restart = r;

            // AsanPrint (no port probe — death check only).
            if matches!(poll_child(&state, |s| &mut s.asanprint), ChildState::Dead) {
                let backed_off = ap_restart
                    .map(|t| t.elapsed() < Duration::from_secs(10))
                    .unwrap_or(false);
                if !backed_off && !SHUTTING_DOWN.load(Ordering::SeqCst) {
                    log("Supervisor: AsanPrint sidecar exited — restarting it");
                    start_asanprint(&app, &state);
                    ap_restart = Some(Instant::now());
                }
            }

            // Postgres: no Child handle (pg_ctl daemonises) — TCP
            // probe + pg_ctl status. Restart when down; after ~30 s
            // of no answer restart regardless (start_postgres stops
            // a wedged postmaster first; WAL recovery makes it safe).
            if port_answers(pg_port()) {
                pg_fails = 0;
                // Wedged-but-accepting Postgres (owner, Dec 4 2026):
                // TCP answers, so the death checks below never fire,
                // yet no query ever comes back — a fresh Node fails
                // /api/health, gets hang-killed, and its replacement
                // fails the same way. Two consecutive Node hang-kills
                // with no healthy probe between them is that exact
                // signature; restart Postgres (start_postgres stops
                // the wedged postmaster first; WAL recovery makes it
                // safe) instead of killing Node forever.
                let backed_off = pg_restart
                    .map(|t| t.elapsed() < Duration::from_secs(10))
                    .unwrap_or(false);
                let past_grace = Instant::now() >= started_at + Duration::from_secs(90);
                if node_hang_kills >= 2
                    && !backed_off
                    && past_grace
                    && !SHUTTING_DOWN.load(Ordering::SeqCst)
                {
                    log("Supervisor: Postgres accepts connections but queries never answer (Node health failing across restarts) — restarting Postgres");
                    match start_postgres(&app, &state) {
                        Ok(()) => log("Supervisor: Postgres restarted (wedge recovery)"),
                        Err(e) => log(&format!("Supervisor: Postgres restart failed: {e}")),
                    }
                    pg_restart = Some(Instant::now());
                    node_hang_kills = 0;
                }
            } else {
                pg_fails += 1;
                let backed_off = pg_restart
                    .map(|t| t.elapsed() < Duration::from_secs(10))
                    .unwrap_or(false);
                let past_grace = Instant::now() >= started_at + Duration::from_secs(90);
                if !backed_off
                    && past_grace
                    && (pg_fails >= 6 || (pg_fails >= 3 && !postgres_running(&app, &state)))
                    && !SHUTTING_DOWN.load(Ordering::SeqCst)
                {
                    log("Supervisor: Postgres not answering — restarting it");
                    match start_postgres(&app, &state) {
                        Ok(()) => log("Supervisor: Postgres restarted"),
                        Err(e) => log(&format!("Supervisor: Postgres restart failed: {e}")),
                    }
                    pg_restart = Some(Instant::now());
                    pg_fails = 0;
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

fn shutdown_sidecars(app: &AppHandle) {
    // The supervisor must never resurrect a sidecar we are about
    // to stop (exit / update install) — flag first, then stop.
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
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

/// shutdown_sidecars with a hard time bound, for the update path:
/// the installer must not wait forever on a wedged pg_ctl. On
/// timeout we proceed anyway — the NSIS installer kills any process
/// still running from the install dir before copying files, so no
/// file can stay locked (owner, Nov 28: the 2.27.9 update died with
/// "Error opening file for writing: node.exe" because the installer
/// raced a still-running node sidecar).
fn shutdown_sidecars_bounded(app: &AppHandle, timeout: Duration) {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    std::thread::spawn(move || {
        shutdown_sidecars(&handle);
        let _ = tx.send(());
    });
    match rx.recv_timeout(timeout) {
        Ok(()) => log("Sidecars stopped"),
        Err(_) => {
            log("Sidecar shutdown timed out — proceeding anyway (leftovers are killed / WAL-recovered)")
        }
    }
}

// ---------------------------------------------------------------------------
// Commands (called from the POS UI)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SyncState {
    /// ISO-8601 timestamp of the last successful sync to staging.
    #[serde(default)]
    last_synced: Option<String>,
    /// Sales still waiting to land after the last run (engine-
    /// written). > 0 means the run "succeeded" but records are
    /// held — the status must say so, never plain "connected".
    #[serde(default)]
    held_count: Option<u64>,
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

// ---------------------------------------------------------------------------
// Server sync (owner, Nov 28): the restaurant runs 100% offline on
// this PC. Sync only copies records to the chosen subdomain — for
// the AsanAI agent's record answers and for backup — and pulls
// master data down. It runs in the background (at the chosen
// interval — Auto = 30 min — plus a manual "Sync now"), and
// a failure never blocks the till.
// Owner (Nov 30 2026): Live (pos.kkrrestaurant.com) is the
// DEFAULT target and sync is ON by default — nobody should have
// to open Server Sync settings for records to reach live. The
// login is captured at desktop sign-in (capture_sync_login); the
// settings card remains for manual control. The work itself is
// done by the bundled Node sync engine (resources/sync/sync.mjs,
// zero npm deps); this shell only stores the settings, spawns it
// with the right env, and surfaces the last-synced stamp +
// connection status to the POS.
// ---------------------------------------------------------------------------

const SYNC_STAGING_URL: &str = "https://kkr.asanaipos.com";
const SYNC_LIVE_URL: &str = "https://pos.kkrrestaurant.com";
/// The seeded KKR tenant (full live copy) — fallback only; the real
/// id is read from the local database when the config is generated.
const KKR_TENANT_FALLBACK: &str = "990624c4-8aff-4e9b-b957-8f9264fc24bf";

static SYNC_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
/// The connection probe (check mode) has its OWN flag: the UI polls
/// it every 60 s, and it must never starve a real sync of the run
/// lock (or be starved by one) — the two only read/write disjoint
/// files (sync-check.out vs sync.log + outbox/tracking/state).
static SYNC_CHECK_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Releases a sync run flag on EVERY exit path — including a panic
/// inside the run (owner, Nov 29 2026: "sync atkna ni chahye"; a
/// flag left set showed "Sync is already running..." forever).
struct SyncRunGuard(&'static std::sync::atomic::AtomicBool);
impl Drop for SyncRunGuard {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

#[derive(Deserialize, Default)]
struct SyncSettings {
    target: Option<String>,
    email: Option<String>,
    enabled: Option<bool>,
    /// Auto-sync interval in minutes (owner, Dec 1 2026): one of
    /// 15 / 30 / 60 / 120, or 0 = Auto (30 min since Dec 11
    /// 2026 — smaller backlog per cycle, lighter cycles; the
    /// owner's four choices are unchanged).
    /// Anything else (or missing) means Auto.
    #[serde(rename = "intervalMinutes", default)]
    interval_minutes: Option<u64>,
    /// One-time Live-default migration marker (Nov 30 2026). Once
    /// true, the saved target/enabled are the owner's own choice
    /// and are never stomped again.
    #[serde(rename = "liveDefaultMigrated", default)]
    live_default_migrated: Option<bool>,
}

#[derive(Deserialize, Default)]
struct SyncCredentials {
    email: Option<String>,
    password: Option<String>,
}

fn sync_settings_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("sync-settings.json")
}

fn sync_credentials_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("sync-credentials.json")
}

fn sync_status_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("sync-status.json")
}

fn sync_dir(app: &AppHandle) -> PathBuf {
    data_dir(app).join("sync")
}

fn read_sync_settings(app: &AppHandle) -> SyncSettings {
    std::fs::read_to_string(sync_settings_path(app))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// Effective auto-sync interval in minutes (owner, Dec 1 2026):
/// the saved choice (15 / 30 / 60 / 120) or 30 for Auto (0),
/// missing, or anything unknown — the shell never trusts an
/// unvalidated value. Auto was hourly until Dec 11 2026, when
/// the sync-cost audit showed long intervals build a backlog
/// whose single heavy cycle stalls the till screen; 30 min
/// halves the per-cycle backlog vs hourly. An explicitly saved
/// 60/120 is still honoured exactly as chosen.
fn sync_interval_minutes(settings: &SyncSettings) -> u64 {
    match settings.interval_minutes {
        Some(15) => 15,
        Some(30) => 30,
        Some(60) => 60,
        Some(120) => 120,
        _ => 30,
    }
}

/// Stored interval value, normalized on save: the four choices
/// and Auto (0) are kept as-is; anything else becomes Auto (0).
fn normalize_interval_minutes(value: Option<u64>) -> u64 {
    match value {
        Some(0) => 0,
        Some(15) => 15,
        Some(30) => 30,
        Some(60) => 60,
        Some(120) => 120,
        _ => 0,
    }
}

fn read_sync_credentials(app: &AppHandle) -> SyncCredentials {
    std::fs::read_to_string(sync_credentials_path(app))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// One-time migration (owner, Nov 30 2026): Live
/// (pos.kkrrestaurant.com) is the DEFAULT sync target and sync is
/// ON by default — nobody should have to open Server Sync
/// settings for records to reach live. A saved target of
/// "staging" (or none) becomes "live" + enabled; any other saved
/// target (incl. live with sync deliberately OFF) is respected.
/// The marker makes it strictly one-time: save_sync_settings
/// stamps it too, so a manual choice made later is never stomped.
fn migrate_sync_defaults(app: &AppHandle) {
    let settings = read_sync_settings(app);
    if settings.live_default_migrated.unwrap_or(false) {
        return;
    }
    let saved_target = settings.target.as_deref().unwrap_or("");
    let (target, enabled) = if saved_target.is_empty() || saved_target == "staging" {
        ("live".to_string(), true)
    } else {
        (saved_target.to_string(), settings.enabled.unwrap_or(false))
    };
    let body = serde_json::json!({
        "target": target.clone(),
        "email": settings.email.clone().unwrap_or_default(),
        "enabled": enabled,
        "intervalMinutes": normalize_interval_minutes(settings.interval_minutes),
        "liveDefaultMigrated": true,
    })
    .to_string();
    match std::fs::write(sync_settings_path(app), body) {
        Ok(()) => log(&format!(
            "Sync defaults migrated: target={target} enabled={enabled} (Live is the default)"
        )),
        Err(e) => log(&format!("Sync defaults migration failed (continuing): {e}")),
    }
}

fn sync_base_url(target: &str) -> &'static str {
    if target == "live" {
        SYNC_LIVE_URL
    } else {
        SYNC_STAGING_URL
    }
}

/// Last connection-check result, persisted so get_sync_settings can
/// report it without a network call: {status, at} (unix secs).
fn write_sync_status(app: &AppHandle, status: &str) {
    let body = serde_json::json!({ "status": status, "at": now_secs() }).to_string();
    let _ = std::fs::write(sync_status_path(app), body);
}

fn read_sync_status(app: &AppHandle) -> (String, u64) {
    if let Ok(text) = std::fs::read_to_string(sync_status_path(app)) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            let status = v
                .get("status")
                .and_then(|s| s.as_str())
                .unwrap_or("unknown")
                .to_string();
            let at = v.get("at").and_then(|s| s.as_u64()).unwrap_or(0);
            return (status, at);
        }
    }
    ("unknown".to_string(), 0)
}

/// Held-sale count from the engine-written sync-state.json
/// (0 when absent/unreadable — older state files have no field).
fn sync_held_count(app: &AppHandle) -> u64 {
    std::fs::read_to_string(sync_state_path(app))
        .ok()
        .and_then(|t| serde_json::from_str::<SyncState>(&t).ok())
        .and_then(|s| s.held_count)
        .unwrap_or(0)
}

fn local_tenant_id(app: &AppHandle) -> String {
    psql_query(app, &pg_database(), "SELECT id FROM tenants LIMIT 1;")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| KKR_TENANT_FALLBACK.to_string())
}

/// Generate the engine's config in the app-data sync dir. Paths are
/// absolute (the engine resolves relatives against its own dir).
/// branchId stays empty — the engine resolves the target branch via
/// /api/branches after login. The DB password is NEVER written here
/// (env only, at spawn time).
fn write_sync_config(app: &AppHandle, settings: &SyncSettings) -> Result<PathBuf, String> {
    let dir = sync_dir(app);
    std::fs::create_dir_all(&dir).map_err(|e| format!("sync dir: {e}"))?;
    let target = settings.target.as_deref().unwrap_or("live");
    let cfg = serde_json::json!({
        "baseUrl": sync_base_url(target),
        "tenant": "kkr",
        "branchId": "",
        "batchSize": 50,
        "keepBackups": 7,
        "localTenantId": local_tenant_id(app),
        "localDb": {
            "host": "127.0.0.1",
            "port": pg_port(),
            "database": pg_database(),
            "user": "postgres"
        },
        "paths": {
            "outbox": dir.join("outbox.json").to_string_lossy(),
            "localStore": dir.join("store.json").to_string_lossy(),
            "state": dir.join("state.json").to_string_lossy(),
            "backups": dir.join("backups").to_string_lossy(),
            "syncTracking": dir.join("sync-tracking.json").to_string_lossy(),
            "tauriState": sync_state_path(app).to_string_lossy()
        }
    });
    let path = dir.join("config.json");
    std::fs::write(&path, cfg.to_string()).map_err(|e| format!("sync config: {e}"))?;
    Ok(path)
}

/// Spawn the bundled sync engine once. mode: "check" (login probe,
/// stdout captured + returned) or "full" (bridge -> push -> pull,
/// output appended to sync.log). Guarded so two runs of the SAME
/// kind never overlap (check and full have separate flags — the
/// 60 s UI probe must never block a real sync). The flag releases
/// via SyncRunGuard on every exit path, panic included.
/// Non-fatal by design: every error comes back as a string.
fn run_sync_process(app: &AppHandle, mode: &str) -> Result<String, String> {
    use std::sync::atomic::Ordering;
    let flag: &'static std::sync::atomic::AtomicBool = if mode == "check" {
        &SYNC_CHECK_RUNNING
    } else {
        &SYNC_RUNNING
    };
    if flag
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("already_running".to_string());
    }
    let _guard = SyncRunGuard(flag);
    run_sync_process_inner(app, mode)
}

fn run_sync_process_inner(app: &AppHandle, mode: &str) -> Result<String, String> {
    let settings = read_sync_settings(app);
    let creds = read_sync_credentials(app);
    let target = settings.target.as_deref().unwrap_or("live");
    let email = creds
        .email
        .clone()
        .or_else(|| settings.email.clone())
        .unwrap_or_default();
    let password = creds.password.clone().unwrap_or_default();
    if email.is_empty() || password.is_empty() {
        return Err("login_failed".to_string());
    }
    let node_exe = resource(app, "node/node.exe");
    let sync_js = resource(app, "sync/sync.mjs");
    if !node_exe.exists() || !sync_js.exists() {
        return Err("unreachable".to_string());
    }
    let config_path = write_sync_config(app, &settings)?;
    let dir = sync_dir(app);
    let out_path = if mode == "check" {
        dir.join("sync-check.out")
    } else {
        dir.join("sync.log")
    };
    let out_file = std::fs::OpenOptions::new()
        .create(true)
        .append(mode != "check")
        .write(true)
        .truncate(mode == "check")
        .open(&out_path)
        .map_err(|e| format!("sync output file: {e}"))?;
    let out_err = out_file
        .try_clone()
        .map_err(|e| format!("sync output clone: {e}"))?;
    let db_password = pg_password(app)?;
    // The engine shells out to psql/pg_dump (bridge reads, pull
    // upserts, pre-push backup). The bundled Postgres bin dir is
    // NOT on the Windows PATH, so a bare spawn fails ENOENT there
    // (the owner's "Sync error" root cause, Nov 29 2026): hand the
    // child the bin dir explicitly (DESKTOP_PG_BIN, which the
    // engine prefers) AND prepend it to PATH as a belt-and-braces.
    let pg_bin_dir = resource(app, "postgres/bin");
    let mut path_parts: Vec<PathBuf> = vec![pg_bin_dir.clone()];
    if let Some(existing) = std::env::var_os("PATH") {
        path_parts.extend(std::env::split_paths(&existing));
    }
    let child_path = std::env::join_paths(path_parts).unwrap_or_default();
    let mut cmd = Command::new(&node_exe);
    let mut child = no_window(&mut cmd)
        .arg(&sync_js)
        .arg(mode)
        .arg("--config")
        .arg(&config_path)
        .current_dir(&dir)
        .env("KKR_SYNC_BASE_URL", sync_base_url(target))
        .env("KKR_SYNC_EMAIL", &email)
        .env("KKR_SYNC_PASSWORD", &password)
        .env("KKR_LOCAL_DB_PASSWORD", &db_password)
        .env("KKR_SYNC_TAURI_STATE", sync_state_path(app))
        .env("DESKTOP_PG_BIN", &pg_bin_dir)
        .env("PATH", &child_path)
        .env("TZ", "Asia/Karachi")
        .stdin(Stdio::null())
        .stdout(Stdio::from(out_file))
        .stderr(Stdio::from(out_err))
        .spawn()
        .map_err(|e| format!("sync spawn: {e}"))?;
    // Bounded wait (check: 30 s; full: 15 min — a first sync pushes
    // the whole local history and takes a pg_dump first).
    let timeout = if mode == "check" {
        Duration::from_secs(30)
    } else {
        Duration::from_secs(900)
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if mode == "check" {
                    let text = std::fs::read_to_string(&out_path).unwrap_or_default();
                    // The check prints ONE JSON line; take the last
                    // non-empty line in case anything else logged.
                    let line = text
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("")
                        .to_string();
                    return Ok(line);
                }
                if status.success() {
                    return Ok(String::new());
                }
                // Surface the engine's own failure line (it prints
                // "[sync] FAILED: <message>" to sync.log) so the
                // caller can classify it (login_failed /
                // unreachable / error) instead of a generic exit
                // code — a login failure must SAY login failed.
                let tail = std::fs::read_to_string(&out_path).unwrap_or_default();
                let failure = tail
                    .lines()
                    .rev()
                    .find(|l| l.contains("[sync] FAILED:"))
                    .map(|l| {
                        l.split("[sync] FAILED:")
                            .nth(1)
                            .unwrap_or(l)
                            .trim()
                            .chars()
                            .take(240)
                            .collect::<String>()
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("sync exited with {status} — see sync.log"));
                return Err(failure);
            }
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    return Err("sync timed out".to_string());
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            Err(e) => return Err(format!("sync wait: {e}")),
        }
    }
}

/// One full sync run (auto-sync loop + manual button share this).
/// Records the outcome in sync-status.json; never panics. Failures
/// are classified so the UI says the true thing: "login_failed"
/// (server reached, credentials refused — re-enter them),
/// "unreachable" (network/timeout — the next cycle retries),
/// "error" (anything else, detail in sync.log), "held" (run OK
/// but sales still waiting — see sync_held_count), or
/// "connected".
fn run_full_sync(app: &AppHandle) {
    match run_sync_process(app, "full") {
        Ok(_) => {
            // Status truth (owner, Dec 1 2026): a run that exits
            // 0 with sales still held (STALE_SESSION / waiting
            // for their session) must NOT read "connected" —
            // the engine stamps held_count in sync-state.json.
            let held = sync_held_count(app);
            if held > 0 {
                log(&format!("Sync run finished OK but {held} sale(s) held"));
                write_sync_status(app, "held");
            } else {
                log("Sync run finished OK");
                write_sync_status(app, "connected");
            }
        }
        Err(e) => {
            log(&format!("Sync run failed: {e}"));
            if e != "already_running" {
                let lower = e.to_lowercase();
                let status = if e == "login_failed"
                    || lower.contains("login failed")
                    || lower.contains("unauthorized")
                    || lower.contains("http 401")
                    || lower.contains("http 403")
                {
                    "login_failed"
                } else if lower.contains("timed out")
                    || lower.contains("fetch failed")
                    || lower.contains("econnrefused")
                    || lower.contains("enotfound")
                    || lower.contains("eai_again")
                    || lower.contains("unreachable")
                    || lower.contains("network")
                {
                    "unreachable"
                } else {
                    "error"
                };
                write_sync_status(app, status);
            }
        }
    }
}

/// Background auto-sync: first run ~1 minute after the sidecars are
/// up, then at the chosen interval (owner, Dec 1 2026: 15 / 30 /
/// 60 / 120 minutes or Auto = 30 min, so the till
/// stays free of sync load) — ON by default (owner, Nov 30 2026);
/// the settings toggle can still turn it off. Reads the settings
/// fresh each cycle so the toggle and the interval take effect
/// without a restart. Non-fatal throughout.
fn start_auto_sync(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            let settings = read_sync_settings(&handle);
            if settings.enabled.unwrap_or(true) {
                run_full_sync(&handle);
            }
            std::thread::sleep(Duration::from_secs(sync_interval_minutes(&settings) * 60));
        }
    });
}

fn sync_settings_json(app: &AppHandle) -> String {
    let settings = read_sync_settings(app);
    let target = settings.target.clone().unwrap_or_else(|| "live".to_string());
    let (status, status_at) = read_sync_status(app);
    let enabled = settings.enabled.unwrap_or(true);
    // Sync ON/OFF (owner, Dec 1 2026): when OFF the status
    // plainly reads "off" everywhere, whatever the last run
    // recorded — the auto-sync loop runs no cycle at all.
    let status = if enabled { status } else { "off".to_string() };
    serde_json::json!({
        "target": target.clone(),
        "baseUrl": sync_base_url(&target),
        "email": settings.email.clone().unwrap_or_default(),
        "enabled": enabled,
        "intervalMinutes": normalize_interval_minutes(settings.interval_minutes),
        "lastSynced": get_last_synced(app.clone()),
        "status": status,
        "statusAt": status_at,
    })
    .to_string()
}

/// Current sync settings for the POS (Settings card + sidebar
/// modal). NEVER returns the password.
#[tauri::command]
fn get_sync_settings(app: AppHandle) -> String {
    sync_settings_json(&app)
}

/// Save sync settings. The password is written ONLY when a
/// non-empty one is supplied (blank = keep the saved password).
/// Persistent across restarts (app-data files).
#[tauri::command]
fn save_sync_settings(
    app: AppHandle,
    target: String,
    email: String,
    password: Option<String>,
    enabled: bool,
    interval_minutes: Option<u64>,
) -> Result<String, String> {
    if target != "staging" && target != "live" {
        return Err("target must be staging or live".to_string());
    }
    // Interval (owner, Dec 1 2026): a supplied value is
    // normalized (15 / 30 / 60 / 120 / 0=Auto kept, anything
    // else -> 60); a missing one keeps the saved choice so an
    // older caller can never reset it by accident.
    let interval = normalize_interval_minutes(
        interval_minutes.or_else(|| read_sync_settings(&app).interval_minutes),
    );
    let body = serde_json::json!({
        "target": target.clone(),
        "email": email.clone(),
        "enabled": enabled,
        "intervalMinutes": interval,
        // A manual save IS the owner's choice — stamp the
        // migration marker so the one-time Live-default
        // migration never stomps it later.
        "liveDefaultMigrated": true,
    })
    .to_string();
    std::fs::write(sync_settings_path(&app), body).map_err(|e| e.to_string())?;
    if let Some(pw) = password {
        if !pw.is_empty() {
            let creds = serde_json::json!({ "email": email.clone(), "password": pw }).to_string();
            std::fs::write(sync_credentials_path(&app), creds).map_err(|e| e.to_string())?;
        }
    }
    log(&format!(
        "Sync settings saved: target={target} enabled={enabled} intervalMinutes={interval}"
    ));
    if !enabled {
        write_sync_status(&app, "off");
    }
    Ok(sync_settings_json(&app))
}

/// Live connection probe: runs the engine's `check` mode (login +
/// /api/me + /api/branches). Returns "connected" | "login_failed" |
/// "unreachable" and records it for get_sync_settings.
#[tauri::command]
fn check_sync_connection(app: AppHandle) -> String {
    // Client mode (second PC): there is no local database to sync
    // — the till PC does the syncing. Never spawn the engine here.
    if read_app_mode(&app).map(|m| m.is_client()).unwrap_or(false) {
        return "client_mode".to_string();
    }
    // Sync OFF (owner, Dec 1 2026): no probe, no cycle — the
    // status plainly reads "off" until turned back ON.
    if !read_sync_settings(&app).enabled.unwrap_or(true) {
        write_sync_status(&app, "off");
        return "off".to_string();
    }
    let status = match run_sync_process(&app, "check") {
        Ok(line) => {
            let parsed: Result<serde_json::Value, _> = serde_json::from_str(&line);
            match parsed {
                Ok(v) => v
                    .get("status")
                    .and_then(|s| s.as_str())
                    .unwrap_or("unreachable")
                    .to_string(),
                Err(_) => "unreachable".to_string(),
            }
        }
        Err(e) if e == "login_failed" => "login_failed".to_string(),
        Err(e) if e == "already_running" => {
            // A sync is mid-flight — report the last known status.
            read_sync_status(&app).0
        }
        Err(_) => "unreachable".to_string(),
    };
    write_sync_status(&app, &status);
    status
}

/// Manual "Sync now": starts one full sync in the background.
/// Returns "started" or "already_running".
#[tauri::command]
fn run_sync_now(app: AppHandle) -> String {
    // Client mode (second PC): no local database — the till PC
    // syncs. Never spawn the engine here.
    if read_app_mode(&app).map(|m| m.is_client()).unwrap_or(false) {
        return "client_mode".to_string();
    }
    use std::sync::atomic::Ordering;
    if SYNC_RUNNING.load(Ordering::SeqCst) {
        return "already_running".to_string();
    }
    let handle = app.clone();
    std::thread::spawn(move || run_full_sync(&handle));
    "started".to_string()
}

/// Zero-config sync login (owner, Nov 30 2026): the POS login page
/// hands each successful desktop sign-in to the shell so Server
/// Sync can connect BY ITSELF — nobody opens sync settings.
/// Desktop users ARE live users (the local database is the Nov 27
/// live copy, same password hashes), so the password typed here
/// is the live password. Safety rules:
///   - only owner/supervisor/manager/cashier sign-ins are captured
///     (the roles allowed to use Server Sync) — a waiter/rider
///     signing in on this PC never becomes the sync identity;
///   - FILL-ONLY: stored credentials are replaced only when none
///     are stored or the last sync status is "login_failed"
///     (known-bad). A working sync identity is never swapped
///     under a live sync (the target refuses sales on another
///     user's session — NOT_YOUR_SESSION).
/// The password is stored exactly like save_sync_settings stores
/// it (app-data file, never returned to the page, never logged).
/// Returns "stored" | "kept" | "skipped" | "skipped_role" | "error".
#[tauri::command]
fn capture_sync_login(app: AppHandle, email: String, password: String) -> String {
    // Client mode (second PC): sign-ins here happen against the
    // TILL's database and this PC never syncs — store nothing.
    if read_app_mode(&app).map(|m| m.is_client()).unwrap_or(false) {
        return "skipped_client_mode".to_string();
    }
    let email = email.trim().to_string();
    if email.is_empty() || password.is_empty() || email.len() > 200 {
        return "skipped".to_string();
    }
    // Role gate against the LOCAL database (the sign-in just
    // succeeded there, so the user exists). Quotes are escaped;
    // the value is a login email, never free SQL.
    let escaped = email.replace('\'', "''");
    let sql = format!(
        "SELECT lower(r.name) FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = lower('{escaped}') LIMIT 1;"
    );
    let role = match psql_query(&app, &pg_database(), &sql) {
        Ok(r) => r.trim().to_string(),
        Err(_) => return "error".to_string(),
    };
    if !matches!(role.as_str(), "owner" | "supervisor" | "manager" | "cashier") {
        return "skipped_role".to_string();
    }
    let creds = read_sync_credentials(&app);
    let have = creds
        .email
        .as_deref()
        .map(|e| !e.is_empty())
        .unwrap_or(false)
        && creds
            .password
            .as_deref()
            .map(|p| !p.is_empty())
            .unwrap_or(false);
    if have && read_sync_status(&app).0 != "login_failed" {
        return "kept".to_string();
    }
    let creds_body =
        serde_json::json!({ "email": email.clone(), "password": password }).to_string();
    if std::fs::write(sync_credentials_path(&app), creds_body).is_err() {
        return "error".to_string();
    }
    // Keep the settings email in step for the UI (target/enabled/
    // migration marker untouched).
    let settings = read_sync_settings(&app);
    let body = serde_json::json!({
        "target": settings.target.clone().unwrap_or_else(|| "live".to_string()),
        "email": email.clone(),
        "enabled": settings.enabled.unwrap_or(true),
        "liveDefaultMigrated": settings.live_default_migrated.unwrap_or(false),
    })
    .to_string();
    let _ = std::fs::write(sync_settings_path(&app), body);
    log(&format!(
        "Sync login captured from desktop sign-in ({email}, role {role})"
    ));
    "stored".to_string()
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
fn get_till_address(app: AppHandle) -> String {
    // Client mode (second PC): the QR must point tablets at the
    // REAL till this PC is connected to, never at this PC.
    if let Some(m) = read_app_mode(&app) {
        if m.is_client() && !m.till_host.is_empty() {
            return format!("http://{}:{}", m.till_host, m.till_port);
        }
    }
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

/// Manual "Update" button (POS sidebar footer, every role):
/// check the update feed now. Returns "latest" or "error:<msg>".
/// If a newer signed version exists it is downloaded + installed
/// and the app restarts into it (this command never returns in
/// that case). Emits events so the UI can show progress:
/// "update-status" ("checking", "found:<version>", "latest",
/// "error:<msg>"), "update-progress" ({downloaded, total} bytes),
/// "update-downloaded" (download done, install starting) and
/// "update-error" (message). The download runs while the till
/// keeps working (owner, Nov 28: show the percentage under the
/// button, do not close the app during download); sidecars stop
/// only in on_before_exit — after the download, BEFORE the
/// installer launches — so no sidecar file is locked when the
/// installer copies (the Nov 28 "Error opening file for writing:
/// node.exe" failure was the installer racing a live node
/// sidecar). The NSIS installer also kills anything still running
/// from the install dir as a second guarantee.
#[tauri::command]
async fn check_update_now(app: AppHandle) -> String {
    use tauri::Emitter;
    let _ = app.emit("update-status", "checking");
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            let msg = format!("error:{e}");
            let _ = app.emit("update-status", &msg);
            let _ = app.emit("update-error", &msg);
            return msg;
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            log(&format!("Manual update check: {version} available — downloading"));
            let _ = app.emit("update-status", &format!("found:{version}"));
            let app_dl = app.clone();
            let app_exit = app.clone();
            let mut downloaded: u64 = 0;
            let mut last_emit: u64 = 0;
            match update
                .download_and_install(
                    |chunk, total| {
                        downloaded += chunk as u64;
                        // Throttle: at most one event per 512 KB,
                        // plus the final chunk.
                        let done = total.map(|t| downloaded >= t).unwrap_or(false);
                        if done || downloaded - last_emit >= 512 * 1024 {
                            last_emit = downloaded;
                            let _ = app_dl.emit(
                                "update-progress",
                                serde_json::json!({"downloaded": downloaded, "total": total}),
                            );
                        }
                    },
                    || {
                        // Download finished: tell the UI, then stop
                        // sidecars (bounded wait) BEFORE the plugin
                        // launches the installer.
                        let _ = app_exit.emit("update-downloaded", ());
                        log("Update downloaded — stopping sidecars before install");
                        shutdown_sidecars_bounded(&app_exit, Duration::from_secs(15));
                    },
                )
                .await
            {
                Ok(()) => {
                    // On Windows the updater exits this process itself
                    // after launching the installer; exit(0) covers
                    // the case where it returns with us still alive.
                    // Sidecars are already stopped (on_before_exit).
                    log("Manual update installed — exiting for the installer");
                    std::process::exit(0);
                }
                Err(e) => {
                    let msg = format!("error:{e}");
                    let _ = app.emit("update-status", &msg);
                    let _ = app.emit("update-error", &msg);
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
            let _ = app.emit("update-error", &msg);
            msg
        }
    }
}

// ---------------------------------------------------------------------------
// System tray (owner, Nov 29): closing the window must NOT kill the
// server — tablets keep working while the PC is on. The window hides
// to the tray; sidecars keep running. Only the tray menu's Exit (or
// an update install, which exits the process directly) ends the app.
// ---------------------------------------------------------------------------

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "tray-open", "Open", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "tray-exit", "Exit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &exit])?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("KKR Desktop POS")
        .menu(&menu)
        // Left click opens the window (on_tray_icon_event below);
        // the menu is for right-click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-open" => show_main_window(app),
            // Full shutdown: app.exit fires RunEvent::ExitRequested,
            // whose handler stops every sidecar before the process
            // ends (same path as before tray mode existed).
            "tray-exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let tray = builder.build(app)?;
    let state: State<AppState> = app.state();
    if let Ok(mut slot) = state.tray.lock() {
        *slot = Some(tray);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// App entry
// ---------------------------------------------------------------------------

fn main() {
    // Item 40 (owner, Nov 29 2026): never let a sidecar failure
    // surface a Windows error dialog or block shutdown.
    suppress_error_dialogs();
    let builder = tauri::Builder::default()
        // One instance only: a second launch must focus the running app,
        // never start a second set of sidecars (the second Node dies with
        // EADDRINUSE and its window shows "refused to connect" — owner's
        // 0.1.8 logs, Nov 26).
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // Relaunching the exe (or the autostart shortcut) shows
            // the running app — including from the tray (Nov 29).
            show_main_window(app);
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            sidecars: Mutex::new(Sidecars::default()),
            tray: Mutex::new(None),
        })
        // Tray mode (owner, Nov 29): the window's close button
        // hides to the tray instead of quitting — sidecars keep
        // running so tablets keep working while the PC is on.
        // A real exit (tray menu Exit, update install) never goes
        // through a window close, so it is unaffected.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![get_last_synced, open_sync_status, get_license_status, get_license_info, activate_license, get_app_version, check_update_now, check_update_available, get_till_address, get_sync_settings, save_sync_settings, check_sync_connection, run_sync_now, capture_sync_login, get_app_mode, set_app_mode, discover_tills, check_till_connection])
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = LOG_FILE.set(data_dir(&handle).join("sidecars.log"));
            // Permanent update-open fix (owner, Dec 12 2026 night):
            // first start after a version change clears the WebView
            // profile BEFORE any navigation, so a stale document /
            // service worker / chunk from the previous build can
            // never be served — the app opens straight to login.
            clear_web_state_on_version_change(&handle);
            // System tray (owner, Nov 29): built first so it is
            // there even while first-run provisioning runs. A tray
            // failure must never stop the POS — log and continue.
            if let Err(e) = build_tray(&handle) {
                log(&format!("Tray icon failed (continuing without it): {e}"));
            }
            // Sidecars start on a background thread so the window can still
            // appear if a sidecar is slow; the window stays hidden until
            // the POS server answers (see below).
            std::thread::spawn(move || {
                let state: State<AppState> = handle.state();
                // Update check first: if a new version installs, this
                // process exits and the installer relaunches the app —
                // sidecars must not start underneath an update.
                check_and_install_update(&handle);
                // App mode (owner, Nov 30): Till PC vs second PC
                // (client). Resolved before anything creates files,
                // so the fresh-install check stays honest. Existing
                // installs resolve to "till" silently (resolve_app_mode
                // records it); only a truly fresh install is asked,
                // once, on the splash — no sidecar has started yet,
                // so either choice is clean. set_app_mode writes
                // app-mode.json; this thread simply waits for it.
                let (resolved_mode, needs_choice) = resolve_app_mode(&handle);
                let app_mode = if needs_choice {
                    log("Fresh install — waiting for the Till PC / second PC choice on the splash screen");
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.show();
                    }
                    loop {
                        std::thread::sleep(Duration::from_millis(500));
                        if let Some(m) = read_app_mode(&handle) {
                            break m;
                        }
                    }
                } else {
                    resolved_mode
                };
                if app_mode.is_client() {
                    // Second PC: no Postgres, no Node, no discovery
                    // responder (a client must never announce itself
                    // as a till), no sync — the window loads the till
                    // PC's POS. The license lock still applies via
                    // the POS gate calling this shell over IPC.
                    run_client_mode(&handle);
                    return;
                }
                log("Till PC mode — starting local sidecars");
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
                start_discovery_responder(install_id(&handle));
                if let Err(e) = start_postgres(&handle, &state) {
                    log(&format!("Postgres sidecar failed: {e}"));
                }
                let mut provision_ok = true;
                if let Err(e) = provision_database(&handle) {
                    provision_ok = false;
                    log(&format!("Database provisioning failed: {e}"));
                    // Never-provisioned self-heal: this install has
                    // NEVER completed setup (no marker), so its cluster
                    // cannot hold business data — the POS is unusable
                    // until the seed lands. Whatever went wrong (stale
                    // cluster from an old version, auth mismatch, or a
                    // half-applied first run from before migrations
                    // became atomic), back the cluster up and provision
                    // once from a clean initdb. Guarded to ONE reset:
                    // if a previous reset's backup already exists, the
                    // fresh cluster had its chance and the failure is
                    // not cluster staleness — retrying the rename every
                    // launch would just fill the disk with backups.
                    if !provisioned_marker(&handle) && !stale_cluster_backup_exists(&handle) {
                        log("Provisioning failed on a never-provisioned install — resetting cluster once (backup kept)");
                        match reset_stale_cluster(&handle, &state)
                            .and_then(|_| provision_database(&handle))
                        {
                            Ok(()) => {
                                provision_ok = true;
                                log("Cluster reset succeeded — database provisioned")
                            }
                            Err(e2) => log(&format!("Cluster reset failed: {e2}")),
                        }
                    }
                }
                if let Err(e) = start_node(&handle, &state) {
                    log(&format!("Node sidecar failed: {e}"));
                }
                start_realtime(&handle, &state);
                start_asanprint(&handle, &state);
                // Supervision (owner, Dec 3 2026): watch the
                // sidecars for the process lifetime — a dead or
                // hung Node/realtime/Postgres restarts by itself
                // instead of disconnecting every tablet until a
                // manual app restart; also keeps the till PC from
                // sleeping while the POS runs.
                start_sidecar_supervisor(handle.clone());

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
                // Fresh install whose database setup failed: the login
                // page would load but reject every account (no seeded
                // credentials) with no explanation. Say so plainly on
                // the splash instead of navigating to a dead login.
                // Provisioning retries on the next launch (the marker
                // is only written on success). An install that once
                // provisioned fine (marker present) navigates normally
                // — its database already holds the real data.
                let fresh_provision_failed = !provision_ok && !provisioned_marker(&handle);
                if fresh_provision_failed {
                    log("Fresh-install database setup failed — showing setup error instead of a login that cannot work");
                }
                if let Some(window) = handle.get_webview_window("main") {
                    if ready && !fresh_provision_failed {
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
                             if(el){el.textContent='App start nahi ho saki. Ye files bhejein: %APPDATA%\\\\com.asantech.kkr-desktop\\\\sidecars.log aur provision.log';}\
                             var sp=document.querySelector('.spin'); if(sp){sp.style.display='none';}",
                        );
                    }
                    let _ = window.show();
                }
                if !ready && !fresh_provision_failed {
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
                // Server sync (owner, Nov 28): background loop, first
                // run ~1 min from now, then at the chosen interval
                // (Auto = 30 min) — ON by default with Live as
                // the target (owner, Nov 30).
                // Started last so it never competes with first-run
                // provisioning.
                migrate_sync_defaults(&handle);
                start_auto_sync(&handle);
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
            // Item 40 (owner, Nov 29 2026): the exit path is
            // hard-bounded so this app can never block Windows
            // shutdown; a graceful stop normally finishes in
            // well under a second, and anything left over is
            // WAL-recovered on next start.
            shutdown_sidecars_bounded(app_handle, Duration::from_secs(8));
        }
    });
}

#[cfg(test)]
mod web_state_clear_tests {
    use super::should_clear_web_state;

    #[test]
    fn first_start_without_marker_clears() {
        // Pre-2.57 installs have no marker; their stale WebView
        // state is exactly what must go.
        assert!(should_clear_web_state(None, "2.57.0"));
    }

    #[test]
    fn version_change_clears() {
        assert!(should_clear_web_state(Some("2.56.0"), "2.57.0"));
        assert!(should_clear_web_state(Some("2.57.0\n"), "2.59.0"));
    }

    #[test]
    fn same_version_keeps_session() {
        assert!(!should_clear_web_state(Some("2.57.0"), "2.57.0"));
        assert!(!should_clear_web_state(Some(" 2.57.0\n"), "2.57.0"));
    }
}
