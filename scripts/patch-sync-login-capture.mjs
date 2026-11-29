// Desktop-only: hand each successful sign-in to the shell so
// Server Sync connects BY ITSELF (owner, Nov 30 2026: "live ko
// default kr do sync m or connect kr do sync ap khud" — nobody
// should have to open Server Sync settings for records to reach
// live).
//
// Desktop users ARE live users (the local database is the Nov 27
// live copy, same password hashes), so the password typed at
// desktop sign-in is the live password. The shell's
// capture_sync_login command stores it exactly like the Server
// Sync settings save does (app-data file, never returned to the
// page, never logged) — but ONLY for owner/supervisor/manager/
// cashier sign-ins, and only when no working sync login is
// stored yet (fill-only; a known-bad stored login is replaced).
//
// The call is fire-and-forget and desktop-only (window.__TAURI__
// exists only inside the desktop app): in a normal browser, on
// tablets, and on live it is a no-op, and a capture failure can
// never block sign-in.
//
// Usage: node scripts/patch-sync-login-capture.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs after patch-sync-settings (order vs other patches free).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const loginFile = join(posRepo, "apps", "app", "app", "login", "page.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "capture_sync_login";

const FIND = `      router.push(data.pinRequired ? "/pin" : "/");`;
const REPLACE = `      // Desktop app only (KKR Desktop POS shell): hand this
      // sign-in to the shell so Server Sync can connect by
      // itself (owner, Nov 30 2026: nobody should have to open
      // sync settings). Desktop users ARE live users (same
      // password hashes), so this password is the live
      // password. The shell stores it only for
      // owner/manager/cashier roles and only when no working
      // sync login is saved. Fire-and-forget: a capture
      // failure must never block sign-in.
      // Injected by scripts/patch-sync-login-capture.mjs.
      try {
        const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
        if (t?.core?.invoke) {
          void t.core
            .invoke("capture_sync_login", { email, password })
            .catch(() => {});
        }
      } catch {
        /* browser — no shell, nothing to capture */
      }
      router.push(data.pinRequired ? "/pin" : "/");`;

let src = read(loginFile);
if (src.includes(MARKER)) {
  console.log("patch-sync-login-capture: already applied — skipping");
  process.exit(0);
}
const count = src.split(FIND).length - 1;
if (count !== 1) {
  console.error(
    `patch-sync-login-capture: anchor count ${count} (expected 1) in ${loginFile}`,
  );
  process.exit(1);
}
src = src.replace(FIND, REPLACE);
writeFileSync(loginFile, src);
console.log("patch-sync-login-capture: applied");
