# KKR Desktop POS — Tauri scaffold

**Status:** 2026-11-25 ~08:10 PKT — scaffold authored on the dev VM. **Not compiled.**
Compiling needs a Windows machine or a GitHub Actions runner (see
`docs/build-windows.md`). The dev VM cannot compile it: crates.io
throughput there is ~3.3 KB/s and a real Tauri dependency tree is tens of
MB (4–12h of downloads). Do NOT run `cargo build` on the dev VM.

## What was authored

| File | What it is |
|---|---|
| `src-tauri/Cargo.toml` | Package `kkr-desktop-pos` 0.1.0; tauri 2.2, tauri-plugin-shell 2.0, tauri-plugin-updater 2.0, serde/serde_json. Release profile: LTO, `panic=abort`, stripped, `opt-level=s`. |
| `src-tauri/src/main.rs` | Tauri v2 shell (435 lines). See "Sidecar manager" below. |
| `src-tauri/tauri.conf.json` | App id `com.asantech.kkr-desktop`, product `KKR Desktop POS`, window 1366×768 (min 1024×600), NSIS bundle target, CSP allowing only localhost:3000 + hub ports 8080/8081, updater endpoint + pubkey placeholders. |
| `src-tauri/build.rs` | Standard Tauri build script (3 lines). |
| `src-tauri/icons/` | icon.png (512), 128x128.png, 32x32.png, icon.ico + README.md. |
| `src/index.html` | Loading splash (26 lines) — shown only if the window opens before the Node server is up. The real UI is the POS web app itself. |
| `installer/kkr-desktop-setup.nsi` | Full NSIS installer script (see "Installer" below). |
| `docs/build-windows.md` | How to build the .exe on Windows / GitHub Actions. |

## Sidecar manager (main.rs)

On startup, in order:
1. **Postgres** — `resources/postgres/bin/pg_ctl.exe start` on
   `127.0.0.1:55432` (env `KKR_PG_PORT`), data dir
   `%APPDATA%\KKR Desktop POS\postgres-data`. First run runs `initdb`
   (once — it refuses a non-empty dir). If the bundle is absent it logs
   and continues (the Node server then fails its DB connect loudly).
2. **Node** — `resources/node/node.exe resources/pos-server/server.js`
   (the Next.js standalone server) on `127.0.0.1:3000`
   (env `KKR_DESKTOP_PORT`), with `DATABASE_URL`/`DATABASE_URL_APP`
   built from `KKR_PG_PASSWORD` (no default password baked in; dev-only
   fallback behind `KKR_ALLOW_DEFAULT_PG_PASSWORD=1`). Stdout/stderr go
   to `%APPDATA%\KKR Desktop POS\node-server.log`.
3. **AsanPrint** — `resources/asanprint/AsanPrint.exe` ONLY if bundled
   (hub :8081 LAN, print bridge :8080 loopback). Absent = browser print
   dialog fallback, same as today.

The window stays hidden until the POS server answers on 127.0.0.1:3000
(up to 60s), then navigates to `/login` and shows. On exit, Node +
AsanPrint are killed and Postgres gets `pg_ctl stop -m fast`, so nothing
is left running.

Commands exposed to the UI:
- `get_last_synced` — reads `%APPDATA%\KKR Desktop POS\sync-state.json`
  (`last_synced` key, ISO-8601). Returns `None` when no sync ever ran.
- `open_sync_status` — opens that file in the default viewer.

## Layout the sidecar manager expects

```
<install>/kkr-desktop-pos.exe
<install>/resources/
  node/node.exe                 (Node runtime, Windows)
  pos-server/server.js          (Next.js standalone server + its static files)
  postgres/bin/{pg_ctl,initdb,postgres}.exe   (bundled Postgres)
  asanprint/AsanPrint.exe       (optional)
%APPDATA%/KKR Desktop POS/
  postgres-data/                (created on first run by initdb)
  postgres.log  node-server.log sidecars.log
  sync-state.json               (written by the sync engine — see below)
```

Env vars (installer/first-run sets `KKR_PG_PASSWORD`; the rest optional):
`KKR_DESKTOP_PORT` (3000), `KKR_PG_PORT` (55432),
`KKR_PG_DATABASE` (`kkr_desktop`), `KKR_PG_PASSWORD` (required in
production), `KKR_ALLOW_DEFAULT_PG_PASSWORD` (dev only).

## Installer

`installer/kkr-desktop-setup.nsi` (NSIS 3.x). Installs to
`$PROGRAMFILES\KKR Desktop POS`, desktop icon + Start Menu entry,
uninstaller registered in Add/Remove Programs, `RequestExecutionLevel
admin`, LZMA solid compression. `%APPDATA%\KKR Desktop POS` (the
database, logs, sync state) is deliberately NOT deleted on uninstall —
the restaurant's data survives an uninstall; delete by hand only if the
owner asks for a full wipe. The Tauri bundler also produces its own NSIS
installer from `tauri.conf.json`; this script is the full installer used
when the sidecar resources are packaged alongside the .exe
(`docs/build-windows.md`, step 4).

## Open integration items (not yet done)

1. **Sync-state file contract (MUST align before first packaged build).**
   The Tauri command reads `%APPDATA%\KKR Desktop POS\sync-state.json`
   with key `last_synced` (ISO-8601). The sync engine in `sync/` currently
   keeps its own `sync/state.json` with key `lastSyncedAt`. The engine (or
   a tiny bridge) must ALSO write the Tauri-side file with the
   `last_synced` key on every successful sync, or `get_last_synced`
   will always return `None`. One-line fix at integration time; do not
   change the engine's own state file.
2. **Updater keys.** `tauri.conf.json` has placeholder endpoint
   (`https://updates.example.invalid/...`) and pubkey
   (`REPLACE_WITH_GENERATED_PUBLIC_KEY`). The owner must generate a
   keypair (`cargo tauri signer generate`) and host the update feed
   before auto-update works. Until then the updater is inert.
3. **Real compile.** Never attempted on the dev VM (crates.io block).
   First compile happens on the Windows build machine / GitHub Actions.
4. **Resource bundling.** The packaging step (step 4 in
   `docs/build-windows.md`) must place the Node runtime, the Next.js
   standalone server output, and the Postgres binaries under
   `resources/` exactly as laid out above, or the sidecar manager will
   refuse to start them.
