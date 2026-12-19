@echo off
rem ============================================================================
rem KKR Desktop POS - build the Windows installer ON THIS PC (one click)
rem
rem Double-click this file. It does the same work as the GitHub Actions build
rem (.github\workflows\build-windows.yml) but locally, in a few minutes:
rem   1. checks the tools are installed (git, node, npm, cargo, rustc, NSIS)
rem   2. pulls the latest code for this repo
rem   3. clones/pulls the private POS repo (pos-repo), pinned to the LIVE version
rem   4. applies the two desktop-only POS patches (realtime URL for LAN
rem      tablets + sidebar version/Update button) - same as the GitHub build;
rem      without them tablets spin on "Reconnecting" and the app shows no
rem      version and no Update button
rem   5. builds the POS server (npm ci + npm run build) + realtime packages
rem   6. builds the Tauri shell (tauri build --no-bundle)
rem   7. stages the app + POS server + realtime + Node + PostgreSQL + migrations
rem   8. builds the installer with NSIS
rem
rem Result: installer\kkr-desktop-pos-setup-<version>.exe
rem One-time setup guide: docs\build-on-windows-pc.md
rem ============================================================================

setlocal EnableExtensions
cd /d "%~dp0"
set "ROOT=%CD%"
title KKR Desktop POS - local build

echo ============================================================
echo  KKR Desktop POS - building the installer on this PC
echo ============================================================
echo.

rem ---------- version (read from the installer script, same as NSIS) -------
set "VERSION="
for /f "tokens=3" %%v in ('findstr /C:"!define VERSION" installer\kkr-desktop-setup.nsi') do set "VERSION=%%~v"
if not defined VERSION (
  echo [FAILED] Could not read the version from installer\kkr-desktop-setup.nsi
  pause
  exit /b 1
)
echo Version: %VERSION%
echo.

rem ---------- 1. check tools ------------------------------------------------
set "STEP=Step 1 - Checking installed tools"
echo [1/8] Checking installed tools ...

where git >nul 2>&1
if errorlevel 1 goto :missing_git
where node >nul 2>&1
if errorlevel 1 goto :missing_node
where npm >nul 2>&1
if errorlevel 1 goto :missing_node
where cargo >nul 2>&1
if errorlevel 1 goto :missing_rust
where rustc >nul 2>&1
if errorlevel 1 goto :missing_rust

rem NSIS: PATH first, then the default install folder (same as the GitHub build)
set "MAKENSIS="
for /f "delims=" %%m in ('where makensis 2^>nul') do set "MAKENSIS=%%m"
if not defined MAKENSIS if exist "%ProgramFiles(x86)%\NSIS\makensis.exe" set "MAKENSIS=%ProgramFiles(x86)%\NSIS\makensis.exe"
if not defined MAKENSIS goto :missing_nsis

git --version
node --version
cargo --version
echo NSIS: %MAKENSIS%
echo.

rem ---------- 2. pull latest code for this repo -----------------------------
set "STEP=Step 2 - Pulling latest code for this repo (git pull)"
echo [2/8] Pulling latest code for this repo ...
git pull
if errorlevel 1 (
  echo.
  echo [WARNING] git pull failed - building with the code already on this PC.
  echo           If GitHub asks you to sign in, complete the browser sign-in
  echo           once ^(Git Credential Manager^), then run this file again.
  echo.
)
echo.

rem ---------- 3. POS repo (private, PINNED to the live version) --------------
rem POS_REF = aa18fe61 (Dec 19 2026, 2.59.0): staging tip with the KKR
rem sidebar dropdown groups + till-note hooks fix + F6 tender carry.
rem GitHub's main branch is far behind, so a plain clone/pull would
rem build an old POS. To re-pin after a ship, update POS_REF here AND
rem in .github\workflows\build-windows.yml.
set "POS_REF=aa18fe618157ad6ebdfc5836d0b0617bf5e3ccb0"
set "STEP=Step 3 - Getting the POS repo (pos-repo)"
echo [3/8] Getting the POS repo (live version %POS_REF:~0,8%) ...
if exist "pos-repo\.git" (
  git -C pos-repo fetch origin
  if errorlevel 1 echo [WARNING] Could not fetch the POS repo - using the copy already on this PC.
) else (
  echo Cloning the private POS repo - first time only ...
  git -c core.autocrlf=false clone https://github.com/asantechpvt-eng/asantech-pos.git pos-repo
  if errorlevel 1 goto :pos_clone_failed
)
rem Keep POS files LF so the build-time patches match (the GitHub build
rem does the same; CRLF files broke patch_realtime on Nov 27).
git -C pos-repo config core.autocrlf false
git -C pos-repo checkout %POS_REF%
if errorlevel 1 goto :fail
echo.

rem ---------- 4. desktop-only POS patches (same as the GitHub build) --------
rem (a) realtime URL: LAN-IP hosts (tablets) must connect to the till on
rem     :4000, not to their own localhost - without this every tablet
rem     spins on "Reconnecting" forever.
rem (b) version + Update button + license days in the sidebar footer.
rem (c) license: Activate-key gate + Settings License card.
rem (d) QR pairing card in Settings (tablet scan-to-connect).
rem (e) 5px border radius on every button and field.
rem (f) desktop UI: Classic fields, Net Total border, Log out smaller,
rem     Refresh hidden, full-screen Classic wrapper.
rem (g) Classic side column drag-resize with the mouse.
rem (h) tablet no-signal popup ("Tab Connect Nahi Hai", no queue).
rem (i) demand no-queue: demands send only while connected.
rem (j) design round 2: zebra lines, F6/F9 highlight, List view removed.
rem (k) server sync: subdomain picker + Connected status (Settings card
rem     + sidebar modal so the cashier can reach it too).
rem Every script fails loudly (exit 1) if upstream changed - the build
rem stops here instead of shipping a broken app. They are idempotent:
rem re-running this file is safe.
set "STEP=Step 4 - Applying desktop patches to the POS code"
echo [4/8] Applying desktop patches to the POS code ...
node scripts\patch-realtime-url.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-version-update.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-license.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-qr-pairing.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-sync-settings.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-border-radius.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-desktop-ui.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-classic-resize.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-tablet-popup.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-demand-noqueue.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-demand-autodeliver.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-data-reset.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-design-round2.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-date-parser.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-cancel-noapproval.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-classic-entry.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-allow-price-change.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-order-popups.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-walking-customer.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-waiter-same-order.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-mismatch-never-block.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-punch-never-block.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-connect-button.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-mobile-header.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-remove-local-hub.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-waiter-no-order-queue.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-demands-all-roles.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-demand-connect-prompt.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-remove-queue-system.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-classic-entry-gap.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-connected-devices.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-connect-state-fix.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-header-tools.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-connected-status.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-classic-1280-fit.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-recent-open-only.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-tablet-bottom-safe.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-sync-login-capture.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-app-mode.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-forms-candela-design.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-chunk-recovery.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-till-note-hooks.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-note-popup.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-light-mode-colors.mjs pos-repo
if errorlevel 1 goto :fail
node scripts\patch-pay-method-carry.mjs pos-repo
if errorlevel 1 goto :fail
echo.

rem ---------- 5. build the POS server ---------------------------------------
set "STEP=Step 5 - Building the POS server (npm ci + npm run build)"
echo [5/8] Building the POS server - this can take a few minutes ...
pushd pos-repo\apps\app
call npm ci
if errorlevel 1 goto :fail
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMddHHmmss"') do set "NEXT_PUBLIC_BUILD_ID=pc-%%i"
call npm run build
if errorlevel 1 goto :fail
popd

rem Realtime sidecar packages (apps\realtime - plain Node + socket.io, no
rem build step). Mirror its Dockerfile: standalone npm install on
rem package.json alone, in build-cache (outside the workspace so npm
rem does not hoist into the monorepo root).
echo Installing realtime server packages ...
if not exist build-cache mkdir build-cache
if not exist build-cache\realtime-build mkdir build-cache\realtime-build
copy /y "pos-repo\apps\realtime\package.json" build-cache\realtime-build\ >nul
if errorlevel 1 goto :fail
copy /y "pos-repo\apps\realtime\server.js" build-cache\realtime-build\ >nul
if errorlevel 1 goto :fail
pushd build-cache\realtime-build
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 goto :fail
popd
echo.

rem ---------- 6. build the Tauri shell --------------------------------------
set "STEP=Step 6 - Building the app shell (tauri build --no-bundle)"
echo [6/8] Building the app shell ...
pushd src-tauri
where tauri >nul 2>&1
if errorlevel 1 (
  echo Tauri CLI not found - installing it once ...
  call npm install -g @tauri-apps/cli@^^2
  if errorlevel 1 goto :fail
)
call tauri build --no-bundle
if errorlevel 1 goto :fail
popd
echo.

rem ---------- 7. stage the installer package --------------------------------
set "STEP=Step 7 - Staging the installer package"
echo [7/8] Staging the installer package ...

if not exist "pos-repo\apps\app\.next\standalone\apps\app\server.js" (
  echo [FAILED] POS build output not found: pos-repo\apps\app\.next\standalone\apps\app\server.js
  goto :fail
)

rem Start clean so no stale files from an older build sneak in
if exist installer\package rmdir /s /q installer\package
if exist installer\package goto :fail
mkdir installer\package\resources\node
mkdir installer\package\resources\pos-server
mkdir installer\package\resources\realtime
mkdir installer\package\resources\postgres
mkdir installer\package\resources\db-init
mkdir installer\package\resources\media
mkdir installer\package\resources\sync\lib

copy /y src-tauri\target\release\kkr-desktop-pos.exe installer\package\ >nul
if errorlevel 1 goto :fail

rem The FULL standalone tree - traced deps live in standalone\node_modules
xcopy /e /i /y "pos-repo\apps\app\.next\standalone\*" "installer\package\resources\pos-server\" >nul
if errorlevel 1 goto :fail

rem Next standalone does NOT include .next\static (client JS/CSS) - copy it in
mkdir installer\package\resources\pos-server\apps\app\.next 2>nul
xcopy /e /i /y "pos-repo\apps\app\.next\static" "installer\package\resources\pos-server\apps\app\.next\static\" >nul
if errorlevel 1 goto :fail

if exist "pos-repo\apps\app\public" xcopy /e /i /y "pos-repo\apps\app\public" "installer\package\resources\pos-server\apps\app\public\" >nul

rem Realtime sidecar (server.js + package.json + its own node_modules,
rem prepared in step 5). Without it the UI socket never connects and
rem every tab shows "Reconnecting" (owner's v0.1.20 screenshots, Nov 27).
xcopy /e /i /y "build-cache\realtime-build\*" "installer\package\resources\realtime\" >nul
if errorlevel 1 goto :fail

rem First-run provisioning: POS migrations + desktop seed
copy /y "pos-repo\infra\db\init\*.sql" installer\package\resources\db-init\ >nul
if errorlevel 1 goto :fail
copy /y db-init\seed-first-run.sql installer\package\resources\db-init\ >nul
copy /y db-init\900_desktop_live_schema_parity.sql installer\package\resources\db-init\ >nul
copy /y db-init\901_desktop_demand_client_sent_at.sql installer\package\resources\db-init\ >nul
copy /y db-init\902_desktop_data_reset_month_closing.sql installer\package\resources\db-init\ >nul
copy /y db-init\903_desktop_demands_read_roles.sql installer\package\resources\db-init\ >nul
copy /y db-init\904_desktop_manager_payroll_access.sql installer\package\resources\db-init\ >nul
copy /y db-init\seed-extra.sql installer\package\resources\db-init\ >nul
if errorlevel 1 goto :fail

rem Bundled menu photos (live KKR media, committed under media\<tenant>\).
rem The shell copies them into the writable app-data media dir on start.
xcopy /e /i /y "media\*" "installer\package\resources\media\" >nul
if errorlevel 1 goto :fail

rem Sync engine (Server Sync): the bundled Node engine the shell spawns
rem (bridge -> push -> pull). Zero npm deps - plain .mjs files.
copy /y sync\sync.mjs installer\package\resources\sync\ >nul
if errorlevel 1 goto :fail
copy /y sync\status.mjs installer\package\resources\sync\ >nul
copy /y sync\config.json installer\package\resources\sync\ >nul
copy /y sync\lib\*.mjs installer\package\resources\sync\lib\ >nul
if errorlevel 1 goto :fail
if not exist installer\package\resources\sync\lib\bridge.mjs goto :fail

if not exist build-cache mkdir build-cache

rem Node 20.19.0 Windows x64 (same pin as the GitHub build) - download once
if not exist "build-cache\node-v20.19.0-win-x64\node.exe" (
  echo Downloading Node 20.19.0 - first time only ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri 'https://nodejs.org/dist/v20.19.0/node-v20.19.0-win-x64.zip' -OutFile 'build-cache\node.zip'; Expand-Archive -Force 'build-cache\node.zip' 'build-cache'"
  if errorlevel 1 goto :fail
  del build-cache\node.zip
)
copy /y "build-cache\node-v20.19.0-win-x64\node.exe" installer\package\resources\node\ >nul
if errorlevel 1 goto :fail

rem PostgreSQL 16.4-1 binaries (same pin as the GitHub build) - download once
rem bin + lib + share are ALL required for postgres.exe to run
if not exist "build-cache\pgsql\bin\postgres.exe" (
  echo Downloading PostgreSQL 16.4-1 - first time only ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri 'https://get.enterprisedb.com/postgresql/postgresql-16.4-1-windows-x64-binaries.zip' -OutFile 'build-cache\pg.zip'; Expand-Archive -Force 'build-cache\pg.zip' 'build-cache'"
  if errorlevel 1 goto :fail
  del build-cache\pg.zip
)
xcopy /e /i /y "build-cache\pgsql\bin" "installer\package\resources\postgres\bin\" >nul
if errorlevel 1 goto :fail
xcopy /e /i /y "build-cache\pgsql\lib" "installer\package\resources\postgres\lib\" >nul
if errorlevel 1 goto :fail
xcopy /e /i /y "build-cache\pgsql\share" "installer\package\resources\postgres\share\" >nul
if errorlevel 1 goto :fail
echo.

rem ---------- 8. build the installer ----------------------------------------
set "STEP=Step 8 - Building the installer (makensis)"
echo [8/8] Building the installer ...
pushd installer
"%MAKENSIS%" kkr-desktop-setup.nsi
if errorlevel 1 goto :fail
popd

echo.
echo ============================================================
echo  BUILD COMPLETE
echo  Setup file: %ROOT%\installer\kkr-desktop-pos-setup-%VERSION%.exe
echo ============================================================
echo.
echo Note: auto-update signing is not done on this PC - it needs the
echo signing key and still happens through the GitHub build.
echo.
start "" "%ROOT%\installer"
pause
exit /b 0

rem ============================================================================
rem Failure paths - every step lands here with its name in %STEP%
rem ============================================================================
:fail
echo.
echo ============================================================
echo  BUILD FAILED at: %STEP%
echo  Read the error above, fix it, then double-click this file again.
echo  Help: docs\build-on-windows-pc.md
echo ============================================================
pause
exit /b 1

:missing_git
echo [MISSING] Git is not installed on this PC.
echo           Install it once from: https://git-scm.com/download/win
echo           Full guide: docs\build-on-windows-pc.md
goto :fail

:missing_node
echo [MISSING] Node.js is not installed on this PC.
echo           Install Node 20 LTS once from: https://nodejs.org/dist/v20.19.0/node-v20.19.0-x64.msi
echo           Full guide: docs\build-on-windows-pc.md
goto :fail

:missing_rust
echo [MISSING] Rust is not installed on this PC.
echo           Install it once from: https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe
echo           Full guide: docs\build-on-windows-pc.md
goto :fail

:missing_nsis
echo [MISSING] NSIS is not installed on this PC.
echo           Install it once from: https://nsis.sourceforge.io/Download
echo           Full guide: docs\build-on-windows-pc.md
goto :fail

:pos_clone_failed
echo.
echo [FAILED] Could not clone the private POS repo.
echo          This repo is private - GitHub sign-in is needed ONE time.
echo          When Git Credential Manager opens a browser window, sign in
echo          to GitHub there, then double-click this file again.
echo          Alternative: install GitHub CLI and run:  gh auth login
echo          Full guide: docs\build-on-windows-pc.md
goto :fail
