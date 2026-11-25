; KKR Desktop POS — NSIS installer script
; Builds kkr-desktop-pos-setup.exe (the setup.exe the till PC installs).
;
; WHAT THIS INSTALLS
;   %PROGRAMFILES%\KKR Desktop POS\
;     kkr-desktop-pos.exe     (Tauri shell)
;     resources\               (Node runtime, Next.js standalone server,
;                              Postgres binaries, AsanPrint — see below)
;   Desktop icon + Start Menu entry, uninstaller (Add/Remove Programs).
;
; WHAT IT DOES NOT DO
;   - No database is created at install time. First app start runs initdb
;     itself (see src-tauri/src/main.rs start_postgres) into
;     %APPDATA%\KKR Desktop POS\postgres-data, and the Node sidecar runs
;     the POS migrations against it. Nothing for the installer to do.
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
!define VERSION "0.1.1"
!define INSTALL_DIR "$PROGRAMFILES\KKR Desktop POS"
!define APP_DIR ".\package"   ; packaging step assembles the files here

Name "${APP_NAME} ${VERSION}"
OutFile "kkr-desktop-pos-setup-${VERSION}.exe"
InstallDir "${INSTALL_DIR}"
InstallDirRegKey HKLM "Software\${APP_NAME}" "InstallDir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install" SecInstall
  SetOutPath "$INSTDIR"
  ; Main binary + sidecar resources (assembled by the packaging step).
  File "${APP_DIR}\${APP_EXE}"
  File /r "${APP_DIR}\resources"

  ; Remember the install location for the uninstaller / upgrades.
  WriteRegStr HKLM "Software\${APP_NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\${APP_NAME}" "Version" "${VERSION}"

  ; Uninstaller (shows in Add/Remove Programs).
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" \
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
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
  DeleteRegKey HKLM "Software\${APP_NAME}"
  RMDir "$INSTDIR"
  ; NOTE: %APPDATA%\KKR Desktop POS (database, logs, sync state) is
  ; deliberately NOT deleted — the restaurant's data survives an uninstall.
  ; Delete it by hand only if the owner asks for a full wipe.
SectionEnd
