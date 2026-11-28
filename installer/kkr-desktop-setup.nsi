; KKR Desktop POS — NSIS installer script
; Builds kkr-desktop-pos-setup.exe (the setup.exe the till PC installs).
;
; WHAT THIS INSTALLS
;   %LOCALAPPDATA%\KKR Desktop POS\
;     kkr-desktop-pos.exe     (Tauri shell)
;     resources\               (Node runtime, Next.js standalone server,
;                              Postgres binaries, migrations, AsanPrint)
;   Desktop icon + Start Menu entry, uninstaller (Add/Remove Programs).
;   Per-user install (no admin) so the in-app auto-updater can install
;   new versions silently without a UAC prompt.
;
; WHAT IT DOES NOT DO
;   - No database is created at install time. First app start provisions
;     everything itself (see src-tauri/src/main.rs: initdb + create DB +
;     migrations + first-run seed) into %APPDATA%\KKR Desktop POS.
;     Nothing for the installer to do.
;   - No network access at install time. No live system is touched.
;
; BUILD (on the Windows build machine, after `cargo tauri build`):
;   The Tauri bundler already produces its own NSIS installer from
;   src-tauri/tauri.conf.json. This script is the FULL installer used when
;   the sidecar resources (Postgres/Node/POS server) are packaged alongside
;   the .exe by the packaging step (docs/build-windows.md, step 4).
;   makensis kkr-desktop-setup.nsi
;
; NOTE: the paths under APP_DIR below are filled in by the packaging step.
; Do not hand-edit the version — it must match src-tauri/Cargo.toml.

!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APP_NAME "KKR Desktop POS"
!define APP_EXE "kkr-desktop-pos.exe"
!define COMPANY "AsanTech (Pvt) Ltd"
!define VERSION "2.27.10"
!define INSTALL_DIR "$LOCALAPPDATA\KKR Desktop POS"
!define APP_DIR ".\package"   ; packaging step assembles the files here

Name "${APP_NAME} ${VERSION}"
OutFile "kkr-desktop-pos-setup-${VERSION}.exe"
InstallDir "${INSTALL_DIR}"
InstallDirRegKey HKCU "Software\${APP_NAME}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

; ONE-CLICK setup (owner, Nov 27): double-click -> installs -> app opens.
; No wizard pages, no choices. The installer closes itself when done.
AutoCloseWindow true
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install" SecInstall
  ; Close a running instance first so files can be overwritten (the
  ; auto-updater runs this installer silently while the app is open).
  ExecWait 'taskkill /F /IM "${APP_EXE}"'
  ; Kill EVERY process still running from the install dir (node /
  ; realtime / postgres sidecars). Killing only the shell exe above
  ; orphaned the node sidecars, which kept resources\node\node.exe
  ; locked and killed the 2.27.9 update with "Error opening file
  ; for writing" (owner, Nov 28) — leaving a mixed install. $$_ is
  ; a literal $_ for PowerShell; $INSTDIR is expanded by NSIS.
  ; Only processes under $INSTDIR are touched — never other apps.
  nsExec::ExecToLog `powershell -NoProfile -Command "Get-Process | ForEach-Object { try { if ($$_.Path -like '$INSTDIR*') { $$_ } } catch {} } | Stop-Process -Force -ErrorAction SilentlyContinue"`
  Pop $0
  Sleep 2000
  SetOutPath "$INSTDIR"
  ; Main binary + sidecar resources (assembled by the packaging step).
  File "${APP_DIR}\${APP_EXE}"
  File /r "${APP_DIR}\resources"

  ; Remember the install location for the uninstaller / upgrades.
  WriteRegStr HKCU "Software\${APP_NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\${APP_NAME}" "Version" "${VERSION}"

  ; Uninstaller (shows in Add/Remove Programs).
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" \
    "DisplayName" "${APP_NAME} ${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" \
    "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" \
    "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" \
    "Publisher" "${COMPANY}"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Shortcuts: desktop icon + Start Menu entry.
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk" "$INSTDIR\uninstall.exe"
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  ; AUTOSTART (owner, Nov 27): the app opens by itself when the PC
  ; turns on — a shortcut in the per-user Startup folder. The cashier
  ; only has to switch the PC on.
  CreateShortcut "$SMSTARTUP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"

  ; ONE-CLICK: always open the app when installing finishes — fresh
  ; install and auto-update alike. The installer then closes itself
  ; (AutoCloseWindow). The app's single-instance guard makes a
  ; double-launch harmless.
  Exec '"$INSTDIR\${APP_EXE}"'
SectionEnd

Section "Uninstall"
  ; Stop a running instance first — do not delete files under a live process.
  ExecWait 'taskkill /F /IM "${APP_EXE}"'
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR\resources"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMSTARTUP\${APP_NAME}.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
  DeleteRegKey HKCU "Software\${APP_NAME}"
  RMDir "$INSTDIR"
  ; NOTE: %APPDATA%\KKR Desktop POS (database, logs, sync state) is
  ; deliberately NOT deleted — the restaurant's data survives an uninstall.
  ; Delete it by hand only if the owner asks for a full wipe.
SectionEnd
