// Desktop-only patch for the POS realtime URL (owner, Nov 27: tablets
// must connect at once, no "Reconnecting" scene, never stuck).
//
// The POS realtimeUrl() sends IP hostnames to http://localhost:4000.
// On the desktop till that is right for the till webview (127.0.0.1)
// but WRONG for a tablet loading http://<till-ip>:3000 — the tablet
// targets itself and spins on "Reconnecting" forever. The fix sends
// LAN-IP hosts to the SAME host on :4000 (the till that served the
// page). Live domains never hit the IP branch, so this is inert on
// live; the proper fix lives on POS branch tablet-realtime-ip-fix
// (commit 606e09d3, tests 16/16) and this patch becomes a no-op once
// that ships to live and POS_REF is re-pinned past it.
//
// Usage: node scripts/patch-realtime-url.mjs <pos-repo-dir>
// Exit 0 = patched or already fixed. Exit 1 = neither pattern found
// (upstream changed — fail loudly instead of shipping the bug).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "lib", "useRealtime.ts");

const OLD = `  if (hostname === "localhost" || /^\\d+\\./.test(hostname)) {
    return "http://localhost:4000";
  }`;

const NEW = `  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return "http://localhost:4000";
  }
  if (/^\\d+\\./.test(hostname)) {
    // LAN IP host (desktop till on the local network): the
    // realtime sidecar runs on the same machine that served this
    // page — connect to THAT host on :4000, never to this
    // device's own localhost (a tablet targeting itself spun on
    // "Reconnecting" forever and fell back to the 30 s poll).
    return \`http://\${hostname}:4000\`;
  }`;

let src;
try {
  // Normalize CRLF -> LF first: the Windows CI runner (and the
  // owner's build PC) clone the POS repo with git autocrlf on, so
  // the checked-out file has CRLF line endings and the multi-line
  // LF pattern below never matches (v0.1.22 build failed exactly
  // here). Writing back LF is fine — Next.js builds either way.
  src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
  process.exit(1);
}

if (src.includes('hostname === "127.0.0.1"')) {
  console.log("realtimeUrl already fixed upstream — patch skipped.");
  process.exit(0);
}

const count = src.split(OLD).length - 1;
if (count !== 1) {
  console.error(
    `PATCH FAILED: expected exactly 1 match of the old realtimeUrl pattern in ${file}, found ${count}. Upstream changed — review manually.`,
  );
  process.exit(1);
}

writeFileSync(file, src.replace(OLD, NEW));
console.log("realtimeUrl patched for desktop LAN tablets.");
