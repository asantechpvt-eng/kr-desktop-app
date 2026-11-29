// Desktop-only demand disconnected-send popup (owner, Nov 29
// 2026 ~18:49 PKT): when section staff send a demand while the
// mobile is not connected to the till PC, a popup appears —
// "apka mobile connect ni h" — with a Connect button (same
// pattern as the waiter Send-to-Kitchen Connect prompt).
// Tapping Connect triggers an immediate reconnect; the demand
// itself is NOT lost either way.
//
// What deliberately STAYS (owner-confirmed same day): the
// demand save/auto-send — a demand sent while the till PC is
// off is saved on the staff mobile and auto-sends with its
// ORIGINAL send time when the PC returns. This patch only
// ADDS the popup on top of that branch; the enqueue below it
// is untouched. Demand delivery is not the order queue.
//
// Applied ONLY to desktop builds; live is never patched.
// Must run AFTER patch-demand-autodeliver (anchors on its text).
//
// Usage: node scripts/patch-demand-connect-prompt.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");

const MARKER = "data-desktop-demand-connect-prompt";

// --- 1. Popup state. --------------------------------------------------------

const STATE_ANCHOR = `  const [notice, setNotice] = useState("");`;

const STATE_NEW = `  const [notice, setNotice] = useState("");
  // Desktop (owner, Nov 29): demand sent while disconnected ->
  // "apka mobile connect ni h" popup with a Connect button.
  const [showDemandConnectPrompt, setShowDemandConnectPrompt] =
    useState(false);`;

// --- 2. Show the popup in the offline demand branch (enqueue stays). --------

const SEND_ANCHOR = `        setLines([]);
        setNote("");
        setNotice(
          "Demand bhej di gayi hai — PC on hotay hi cashier ko mil jayegi.",
        );
        setError(null);`;

const SEND_NEW = `        setLines([]);
        setNote("");
        setNotice(
          "Demand bhej di gayi hai — PC on hotay hi cashier ko mil jayegi.",
        );
        setError(null);
        // Desktop (owner, Nov 29): the mobile is not connected
        // right now — say so plainly with a Connect button. The
        // demand above is already saved on this device and
        // auto-sends with its original time when the till PC
        // returns; Connect just reconnects immediately.
        setShowDemandConnectPrompt(true);`;

// --- 3. Popup JSX (mirrors the waiter Connect prompt). ----------------------

const JSX_ANCHOR = `  return (
    <div className={\`space-y-5 max-[640px]:space-y-4 \${TIGHT_CARD}\`}>
      <div className="flex flex-wrap items-start gap-3">`;

const JSX_NEW = `  return (
    <div className={\`space-y-5 max-[640px]:space-y-4 \${TIGHT_CARD}\`}>
      {showDemandConnectPrompt && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="alertdialog"
          aria-modal="true"
          aria-label="Mobile Connect Nahi Hai"
          data-desktop-demand-connect-prompt="1"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-zinc-900 p-6 shadow-2xl">
            <div className="mb-4 flex items-center gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-red-500/20 text-2xl">
                ⚠️
              </span>
              <h2 className="text-xl font-bold text-red-400">
                Mobile Connect Nahi Hai
              </h2>
            </div>
            <p className="mb-6 text-base text-zinc-200">
              apka mobile connect ni h — demand is mobile par
              mehfooz hai, PC on hotay hi cashier ko mil jayegi.
              Abhi connect karne ke liye Connect dabayein.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  try {
                    (
                      window as unknown as {
                        KkrTablet?: { reconnect?: () => void };
                      }
                    ).KkrTablet?.reconnect?.();
                  } catch {
                    /* browser — the connection returns by itself */
                  }
                  setShowDemandConnectPrompt(false);
                }}
                className="min-h-[48px] flex-1 rounded-xl bg-orange-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-orange-500 active:bg-orange-700"
              >
                Connect
              </button>
              <button
                onClick={() => setShowDemandConnectPrompt(false)}
                className="min-h-[48px] flex-1 rounded-xl bg-zinc-700 px-6 py-3 text-lg font-bold text-white transition hover:bg-zinc-600 active:bg-zinc-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-3">`;

// --- driver -----------------------------------------------------------------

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

const src = read(file);
if (src === null) {
  console.error(`Cannot read MySectionApp.tsx (${file})`);
  process.exit(1);
}

if (src.includes(MARKER)) {
  console.log("MySectionApp already patched — skipped.");
  console.log("Demand connect-prompt patch done.");
  process.exit(0);
}

for (const [label, anchor] of [
  ["popup state", STATE_ANCHOR],
  ["offline demand branch", SEND_ANCHOR],
  ["main return", JSX_ANCHOR],
]) {
  if (count(src, anchor) !== 1) {
    console.error(
      `MySectionApp: ${label} anchor not found exactly once — upstream changed; failing loudly.`,
    );
    process.exit(1);
  }
}

let out = src;
out = out.replace(STATE_ANCHOR, STATE_NEW);
out = out.replace(SEND_ANCHOR, SEND_NEW);
out = out.replace(JSX_ANCHOR, JSX_NEW);

// Post-conditions: popup present AND the demand save/auto-send
// enqueue untouched (owner rule — demand delivery stays).
if (!out.includes(MARKER) || !out.includes("apka mobile connect ni h")) {
  console.error("MySectionApp: demand popup missing after patch — failing loudly.");
  process.exit(1);
}
if (!out.includes("setShowDemandConnectPrompt(true)")) {
  console.error("MySectionApp: popup trigger missing after patch — failing loudly.");
  process.exit(1);
}
if (count(out, "box.enqueue(") !== count(src, "box.enqueue(")) {
  console.error("MySectionApp: demand enqueue changed — failing loudly.");
  process.exit(1);
}

writeFileSync(file, out);
console.log(
  "MySectionApp: disconnected demand send now shows the Connect popup (demand save/auto-send untouched).",
);
console.log("Demand connect-prompt patch done.");
