fn main() {
    // Declare the app commands so tauri-build generates allow-<cmd>
    // permissions for them. The POS pages are served by the Node
    // sidecar on http://127.0.0.1:3000 — a REMOTE origin to Tauri —
    // and app commands are NOT callable from a remote origin until
    // a capability grants them (capabilities/remote-pos.json).
    // Without this, the version line, Update button, license card
    // and activation gate silently never appear (owner, Nov 28).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_last_synced",
            "open_sync_status",
            "get_license_status",
            "get_license_info",
            "activate_license",
            "get_app_version",
            "check_update_now",
            "check_update_available",
            "get_till_address",
            "get_sync_settings",
            "save_sync_settings",
            "check_sync_connection",
            "run_sync_now",
            "capture_sync_login",
            "get_app_mode",
            "set_app_mode",
            "discover_tills",
            "check_till_connection",
        ]),
    ))
    .expect("failed to run tauri-build");
}
