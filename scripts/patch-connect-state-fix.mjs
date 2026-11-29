// Desktop-only CONNECT STATE fix (owner bug, Nov 29 2026
// ~19:07 PKT, photo): the tab/mobile showed "Connected" BY
// DEFAULT even though the owner never connected.
//
// Root cause (af0abf3 web code): `savedConnection` started as
// useState(true) and was only ever updated when the native
// bridge exposed hasSavedConnection(). In a plain browser (no
// bridge) — or with an older tablet app without the check —
// it stayed true forever ("the page itself came from the
// till, so it counts as saved"), so a mere page load faked
// the Connected state.
//
// Fix: Connected must reflect the REAL paired state.
//   - savedConnection starts FALSE.
//   - The poll sets it from the bridge check, or FALSE when
//     there is no bridge / no check / no saved pairing.
//   - Never connected -> DISCONNECTED (Connect only). Paired
//     + reachable -> Connected + Remove. Remove (one tap,
//     native clear-prefs-only in af0abf3) -> disconnected,
//     never the login screen (native side verified: no
//     navigation on remove; setup shows only at app launch
//     with no saved host or on the change-address tap).
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-connect-state-fix.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";

function read(f) {
  try {
    return readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function applyEdits(label, src, edits) {
  for (const [name, anchor] of edits.map((e) => [e[0], e[1]])) {
    if (count(src, anchor) !== 1) {
      fail(`${label}: ${name} anchor not found exactly once — upstream changed; failing loudly.`);
    }
  }
  let out = src;
  for (const [, anchor, replacement] of edits) {
    out = out.replace(anchor, replacement);
  }
  return out;
}

const MARKER = "a mere page load never fakes";

const READ_OLD = `  const [savedConnection, setSavedConnection] = useState(true);`;

const READ_NEW = `  const [savedConnection, setSavedConnection] = useState(false);`;

const POLL_OLD = `        if (bridge?.hasSavedConnection)
          setSavedConnection(Boolean(bridge.hasSavedConnection()));
      } catch {
        /* keep last known */
      }`;

const POLL_NEW = `        // Desktop (owner, Nov 29 2026): Connected must reflect
        // the REAL paired state — a mere page load never fakes
        // it. No bridge (plain browser), an older app without
        // the check, or no saved pairing = NOT connected
        // (Connect button only).
        setSavedConnection(Boolean(bridge?.hasSavedConnection?.()));
      } catch {
        setSavedConnection(false);
      }`;

// --- WaiterApp ---------------------------------------------------------------

{
  const file = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read WaiterApp.tsx (${file})`);
  if (src.includes(MARKER)) {
    console.log("WaiterApp already patched — skipped.");
  } else {
    src = applyEdits("WaiterApp", src, [
      [
        "connect comment",
        `  // Connect only. No bridge (browser) = the page itself came
  // from the till, so it counts as saved.`,
        `  // Connect only. No bridge (browser) = NOT connected — a
  // page load alone never shows Connected.`,
      ],
      ["savedConnection default", READ_OLD, READ_NEW],
      ["savedConnection poll", POLL_OLD, POLL_NEW],
    ]);
    writeFileSync(file, src);
    console.log("WaiterApp: Connected reflects the real paired state.");
  }
}

// --- MySectionApp ------------------------------------------------------------

{
  const file = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read MySectionApp.tsx (${file})`);
  if (src.includes(MARKER)) {
    console.log("MySectionApp already patched — skipped.");
  } else {
    src = applyEdits("MySectionApp", src, [
      [
        "connect comment",
        `  // Connect only. No bridge (browser) = the page itself came
  // from the till, so it counts as saved.`,
        `  // Connect only. No bridge (browser) = NOT connected — a
  // page load alone never shows Connected.`,
      ],
      ["savedConnection default", READ_OLD, READ_NEW],
      ["savedConnection poll", POLL_OLD, POLL_NEW],
    ]);
    writeFileSync(file, src);
    console.log("MySectionApp: Connected reflects the real paired state.");
  }
}

console.log("Connect-state fix patch done.");
