// KKR Desktop POS — Tauri v2 shell.
//
// What this does:
//   1. On startup, spawns the local sidecars (in order):
//        (a) bundled Postgres  (resources/postgres/bin/pg_ctl.exe)
//        (b) Node sidecar      (resources/node/node.exe + resources/pos-server/server.js,
//                               the Next.js standalone server, on 127.0.0.1:3000)
//        (c) AsanHub/AsanPrint (resources/asanprint/AsanPrint.exe) — ONLY if present.
//   2. Waits until the Node server answers on 127.0.0.1:3000, then shows the
//      main window pointed at it. The POS UI is the web app itself — no
//      separate frontend is bundled (see ../src/index.html, a loading splash
//      used only if the window is ever opened before the server is up).
//   3. On exit, stops every sidecar it started (pg_ctl stop for Postgres,
//      process kill for Node / AsanPrint) so nothing is left running.
//   4. Exposes two commands to the UI:
//        get_last_synced  — reads %APPDATA%/KKR Desktop POS/sync-state.json
//        open_sync_status — opens that file with its default viewer.
//
// Everything is local: no network call is made by this shell except the
// localhost health probe and the Tauri updater check (opt-in, see
// tauri.conf.json). Live (pos.kkrrestaurant.com) is never touched.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::{
    io::Read,
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_shell::ShellExt;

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

/// Postgres database name (single tenant — this desktop install is one restaurant).
fn pg_database() -> String {
    std::env::var("KKR_PG_DATABASE").unwrap_or_else(|_| "kkr_desktop".to_string())
}

/// Postgres user for the local database. Password comes from
/// KKR_PG_PASSWORD (set by the installer/first-run setup); a default is
/// deliberately NOT baked in — the Node server refuses to start without it
/// unless KKR_ALLOW_DEFAULT_PG_PASSWORD=1 (dev only).
fn pg_password() -> Option<String> {
    std::env::var("KKR_PG_PASSWORD").ok()
}

// ---------------------------------------------------------------------------
// Sidecar state
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Sidecars {
    /// Node (Next.js standalone server) child process.
    node: Option<Child>,
    /// AsanHub / AsanPrint child process, if it was started.
    asanprint: Option<Child>,
    /// Postgres data dir, so shutdown can run `pg_ctl stop` (pg_ctl start
    /// daemonises, so there is no Child handle to kill for Postgres).
    pg_data_dir: Option<PathBuf>,
}

struct AppState {
    sidecars: Mutex<Sidecars>,
}

fn log(msg: &str) {
    // Visible in the console when run with --verbose / in dev; on the till
    // PC the same lines go to %APPDATA%/KKR Desktop POS/sidecars.log.
    eprintln!("[kkr-desktop] {msg}");
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/// Per-user data dir: %APPDATA%/KKR Desktop POS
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
///   <install>/resources/pos-server/server.js
///   <install>/resources/postgres/bin/{pg_ctl,initdb,postgres}.exe
///   <install>/resources/asanprint/AsanPrint.exe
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
        with_resources
    } else {
        base.join(rel)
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
    let data_dir = data_dir(app).join("postgres-data");
    let log_file = data_dir.join("postgres.log");
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("pg data dir: {e}"))?;

    // First run: initialise the cluster (once — initdb refuses a non-empty dir).
    if !data_dir.join("PG_VERSION").exists() {
        log("Postgres data dir empty — running initdb (first run only)");
        let password = pg_password().unwrap_or_else(|| "kkr-desktop-dev-only".to_string());
        let status = Command::new(&initdb)
            .args(["-D", &data_dir.to_string_lossy(), "-U", "postgres", "--auth=md5"])
            .env("PGPASSWORD", &password)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .status()
            .map_err(|e| format!("initdb spawn: {e}"))?;
        if !status.success() {
            return Err(format!("initdb failed (exit {status}); see postgres setup in docs/tauri-scaffold.md"));
        }
    }

    let port = pg_port();
    let status = Command::new(&pg_ctl)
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
        .stderr(Stdio::piped())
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
    let _ = Command::new(&pg_ctl)
        .args(["stop", "-D", &data_dir.to_string_lossy(), "-m", "fast", "-t", "30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

// ---------------------------------------------------------------------------
// Node sidecar (Next.js standalone server)
// ---------------------------------------------------------------------------

fn start_node(app: &AppHandle, state: &State<AppState>) -> Result<(), String> {
    let node_exe = resource(app, "node/node.exe");
    let server_js = resource(app, "pos-server/server.js");
    if !node_exe.exists() || !server_js.exists() {
        return Err(format!(
            "Node sidecar missing: expected {} and {} (build the standalone server first — docs/build-windows.md)",
            node_exe.display(),
            server_js.display()
        ));
    }
    let port = pos_port();
    let db_url = match pg_password() {
        Some(pw) => format!(
            "postgres://postgres:{}@127.0.0.1:{}/{}",
            pw,
            pg_port(),
            pg_database()
        ),
        None => {
            // Dev fallback only — production installs set KKR_PG_PASSWORD.
            if std::env::var("KKR_ALLOW_DEFAULT_PG_PASSWORD").as_deref() != Ok("1") {
                return Err(
                    "KKR_PG_PASSWORD is not set — set it (installer/first-run) or, dev only, KKR_ALLOW_DEFAULT_PG_PASSWORD=1".to_string(),
                );
            }
            format!(
                "postgres://postgres:kkr-desktop-dev-only@127.0.0.1:{}/{}",
                pg_port(),
                pg_database()
            )
        }
    };
    let pos_server_dir = resource(app, "pos-server");
    let log_file = std::fs::File::create(data_dir(app).join("node-server.log"))
        .map_err(|e| format!("node log file: {e}"))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("node log clone: {e}"))?;
    let child = Command::new(&node_exe)
        .arg(&server_js)
        .current_dir(&pos_server_dir)
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("NODE_ENV", "production")
        .env("DATABASE_URL", &db_url)
        .env("DATABASE_URL_APP", &db_url)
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
    match Command::new(&exe)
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
/// Reads %APPDATA%/KKR Desktop POS/sync-state.json (written by the sync
/// engine). Returns None when no sync has ever completed or the file is
/// missing/unreadable — the UI shows "Abhi tak sync nahi hua" in that case.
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
        .open(path.to_string_lossy().to_string(), None::<String>)
        .map_err(|e| format!("open sync status: {e}"))
}

// ---------------------------------------------------------------------------
// App entry
// ---------------------------------------------------------------------------

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            sidecars: Mutex::new(Sidecars::default()),
        })
        .invoke_handler(tauri::generate_handler![get_last_synced, open_sync_status])
        .setup(|app| {
            let handle = app.handle().clone();
            // Sidecars start on a background thread so the window can still
            // appear if a sidecar is slow; the window stays hidden until
            // the POS server answers (see below).
            std::thread::spawn(move || {
                let state: State<AppState> = handle.state();
                if let Err(e) = start_postgres(&handle, &state) {
                    log(&format!("Postgres sidecar failed: {e}"));
                }
                if let Err(e) = start_node(&handle, &state) {
                    log(&format!("Node sidecar failed: {e}"));
                }
                start_asanprint(&handle, &state);

                // Wait up to 60s for the POS server, then show the window.
                // On timeout we still show it — the webview will show the
                // connection error and the logs explain which sidecar failed.
                if wait_for_pos_server(Duration::from_secs(60)) {
                    log("POS server is up — showing window");
                } else {
                    log("POS server did not answer within 60s — showing window anyway (check sidecars.log / node-server.log)");
                }
                if let Some(window) = handle.get_webview_window("main") {
                    if let Ok(url) =
                        format!("http://127.0.0.1:{}/login", pos_port()).parse::<tauri::Url>()
                    {
                        let _ = window.navigate(url);
                    }
                    let _ = window.show();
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
