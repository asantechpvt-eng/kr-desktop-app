# Building the KKR Desktop POS .exe

**Do NOT build on the dev VM.** Its crates.io throughput is ~3.3 KB/s; a
real Tauri dependency tree (tens of MB) takes 4–12h to download before
compiling even starts. Build on a Windows PC or GitHub Actions instead.
Everything below is free/open-source; no paid service is involved.

## Route 1 — Owner's Windows PC (supported path, recommended first)

Prerequisites on the PC: Rust stable (rustup.rs), Node.js 20+ LTS, NSIS
3.x (nsis.sourceforge.io, for the installer script), Git.

```powershell
git clone <kkr-desktop-app repo> kkr-desktop-app
cd kkr-desktop-app
# 1. Build the POS standalone server (from the POS repo, same machine):
#    cd asantech-pos/apps/app ; npm ci ; npm run build
#    -> .next/standalone/apps/app/server.js
# 2. Copy the standalone server output to src-tauri packaging input
#    (see step 4 layout).
# 3. Tauri build (downloads crates on the PC — fast there):
cd src-tauri
cargo tauri build
# -> src-tauri/target/release/kkr-desktop-pos.exe
# -> src-tauri/target/release/bundle/nsis/kkr-desktop-pos_0.1.0_x64-setup.exe
#    (Tauri's own NSIS installer, from tauri.conf.json)
```

## Route 2 — GitHub Actions (windows-latest runner)

Standard Tauri CI. Needs a repo for this project (owner decision — the
project currently lives only in `~/workspace/kkr-desktop-app/`).

```yaml
# .github/workflows/build-windows.yml (sketch)
jobs:
  build:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: cd src-tauri && cargo tauri build
      - uses: actions/upload-artifact@v4
        with:
          name: kkr-desktop-pos-setup
          path: src-tauri/target/release/bundle/nsis/*-setup.exe
```

Free minutes exist even for private repos; the Tauri + NSIS toolchain
is preinstalled on `windows-latest`.

## Step 4 — Packaging the sidecars (both routes)

The Tauri NSIS bundle above ships only the shell. The full installer
(`installer/kkr-desktop-setup.nsi`) additionally needs, under
`installer/package/`:

```
installer/package/
  kkr-desktop-pos.exe            (from cargo tauri build)
  resources/
    node/node.exe                (Node 20+ Windows x64 binary)
    pos-server/server.js         (+ the whole .next/standalone output:
                                  server.js, .next/static, public, package.json)
    postgres/bin/                (PostgreSQL 16 Windows x64 binaries:
                                  pg_ctl.exe, initdb.exe, postgres.exe + DLLs)
    asanprint/AsanPrint.exe      (optional — from ~/workspace/asanprint/)
```

Then: `makensis installer/kkr-desktop-setup.nsi`
→ `installer/kkr-desktop-pos-setup-0.1.0.exe`.

Postgres binaries for Windows come from the official PostgreSQL
installer (postgresql.org/download/windows — "No installer" binaries
archive) or `initdb` from an existing install; they are free (PostgreSQL
Licence). Node.exe is the official Windows binary (nodejs.org).

## First run on the till PC

1. Double-click `kkr-desktop-pos-setup-0.1.0.exe` → Next → Finish.
   Desktop icon "KKR Desktop POS" appears.
2. First launch: the shell runs `initdb` (creates
   `%APPDATA%\KKR Desktop POS\postgres-data`), starts Postgres on
   127.0.0.1:55432, starts the Node server on 127.0.0.1:3000, opens the
   POS login. The POS migrations run against the local DB on first
   server start (same as a fresh staging deploy).
3. First sync (needs net once): pull master data (items/prices) from
   staging, or seed locally — see `sync/STAGING-TEST.md`.
4. After that the till works fully offline. Net is only needed for the
   daily sync to the cloud and for app updates.

## Versioning

Version `0.1.0` must match in three places: `src-tauri/Cargo.toml`,
`src-tauri/tauri.conf.json`, `installer/kkr-desktop-setup.nsi`
(`!define VERSION`). Bump all three together.
