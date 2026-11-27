# Build on Your Windows PC (one click)

This guide builds the KKR Desktop POS installer **on your own Windows PC**
instead of GitHub. A local build takes a few minutes. The GitHub build
takes about 25 minutes plus queue time.

You do the **one-time setup once**. After that, every build is one
double-click.

---

## One-time setup (install once)

Install these 5 things. All are free. Keep the default options in every
installer.

### 1. Git
- Download: https://git-scm.com/download/win
- Run the installer, keep clicking **Next** with default options.
- This also installs **Git Credential Manager**, which signs you in to
  GitHub in the browser when needed.

### 2. Node.js 20
- Download: https://nodejs.org/dist/v20.19.0/node-v20.19.0-x64.msi
- Run the installer with default options.

### 3. Visual Studio Build Tools (C++ compiler)
- Download: https://aka.ms/vs/17/release/vs_BuildTools.exe
- Run it. In the installer window, tick the workload
  **"Desktop development with C++"**, then click **Install**.
- This is a large download (a few GB). It is needed to compile the app.

### 4. Rust
- Download: https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe
- Run it. A black window opens. Press **Enter** to accept the default
  install (MSVC toolchain). Wait until it says Rust is installed.

### 5. NSIS (installer maker)
- Download: https://nsis.sourceforge.io/Download
- Run the installer with default options.

After installing all 5, **restart the PC once** so every tool is found.

You also need about **10 GB free disk space** (build tools + build
output).

---

## First-time GitHub sign-in (one time)

The POS code repo (`asantechpvt-eng/asantech-pos`) is **private**, so
GitHub asks who you are the first time the build downloads it.

1. Double-click `build-on-pc.bat` (see below).
2. When it reaches "Getting the POS repo", Git Credential Manager opens
   a **browser window**. Sign in to GitHub there and approve.
3. The build continues by itself. This sign-in is remembered — you will
   not be asked again.

Alternative: install GitHub CLI
(https://github.com/cli/cli/releases/download/v2.63.2/gh_2.63.2_windows_amd64.msi),
open a terminal, and run `gh auth login` once.

---

## Daily use — build in one click

1. Open the `kkr-desktop-app` folder.
2. **Double-click `build-on-pc.bat`.**
3. A black window shows 7 steps. Wait a few minutes.
   - The **first** build is slower: it downloads the POS repo, Node,
     PostgreSQL, and Rust libraries. Later builds reuse them.
4. When it says **BUILD COMPLETE**, the setup file is ready:
   `installer\kkr-desktop-pos-setup-<version>.exe`
   The `installer` folder opens by itself so you can copy the file.

The script always pulls the latest code first, so the build is never
out of date.

---

## Version number

The version (for example `0.1.18`) lives in **5 places** and all 5 must
match:

1. `src-tauri\Cargo.toml` — `version = "0.1.18"`
2. `src-tauri\tauri.conf.json` — `"version": "0.1.18"`
3. `installer\kkr-desktop-setup.nsi` — `!define VERSION "0.1.18"`
4. `.github\workflows\build-windows.yml` — the artifact names
   (`kkr-desktop-pos-setup-0.1.18`, `kkr-desktop-update-0.1.18`)
5. `.github\workflows\build-windows.yml` — the signing step's
   `version` and the `latest.json` download URL

**You do not need to touch these.** The agent bumps the version in all
5 places before each release and pushes it; your next double-click
builds the new version automatically. The setup file name always
carries the version, so old and new builds never mix up.

---

## Troubleshooting

**"BUILD FAILED at: Step 1 - Checking installed tools" / [MISSING] ...**
One of the 5 tools is not installed, or the PC was not restarted after
installing. Install the named tool from the link shown, restart, retry.

**Step 3 fails: "Could not clone the private POS repo" /
"Authentication failed" / "Repository not found"**
GitHub sign-in is missing. Do the first-time sign-in above. Note:
"Repository not found" usually means *not signed in*, not that the repo
is gone.

**Step 6 fails with `linker 'link.exe' not found` or `MSVC` errors**
The C++ compiler is missing. Re-run the Visual Studio Build Tools
installer and tick **"Desktop development with C++"**. Then retry.

**Step 5 fails during `npm ci` (network errors, `EBUSY`, `EPERM`)**
Close any program using files in the folder (editor, running POS),
check the internet connection, and run the build again. `npm ci` is
safe to re-run.

**Step 4 fails: "neither pattern found" / "anchor was not found"**
The desktop patches no longer match the POS code (the POS changed).
Do not skip this step — without the patches tablets show
"Reconnecting" and the app has no version/Update button. Send a
screenshot of the error; the patch scripts get updated and you
re-run the build.

**Step 6 fails downloading crates (`failed to download`, timeouts)**
The first Rust build downloads libraries from the internet. Check the
connection and re-run — already-downloaded libraries are kept, so each
retry gets further.

**Windows SmartScreen warns about the setup file ("Windows protected
your PC")**
The installer is not code-signed yet. Click **More info → Run anyway**.
This is expected for our own builds.

---

## What the local build does NOT do

- **Auto-update signing** needs the private signing key, which is kept
  out of this PC on purpose. Signing still happens through the GitHub
  build when an update is published.
- **The CI smoke test** (booting the database and checking a real
  login) runs on GitHub builds. On this PC, installing the setup file
  and opening the app is the test.

Everything else — code, POS server, Node, PostgreSQL, migrations,
seed users, installer — is identical to the GitHub build.
