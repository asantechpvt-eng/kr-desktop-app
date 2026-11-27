// Desktop-only no-signal send block (owner, Nov 28): when a tab
// has NO signal, Send to Kitchen must NOT punch and must NOT
// queue — the waiter gets a clear popup ("Tab Connect Nahi Hai"
// + Connect button, cart intact). Signal aate hi tab khud connect
// ho jati hai (socket auto-reconnect + tablet probe loop) aur
// popup khud band ho jata hai; waiter dobara Send dabata hai.
// Weak signal still punches (the save simply goes through).
// Desktop builds only — the live web POS keeps its offline queue.
//
// Usage: node scripts/patch-tablet-popup.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const STATE_ANCHOR = `  /** The clear error modal state — set by showOrderErrorModal. */
  const [errorModal, setErrorModal] = useState<{
    title: string;
    message: string;
    steps: string[];
  } | null>(null);`;
const STATE_NEW = `  /** The clear error modal state — set by showOrderErrorModal. */
  const [errorModal, setErrorModal] = useState<{
    title: string;
    message: string;
    steps: string[];
  } | null>(null);

  // Desktop (owner, Nov 28): no-signal send block. When the tab
  // is not connected, a manual save/send shows this popup instead
  // of queueing (no queue confusion); it closes by itself the
  // moment the connection returns.
  const [notConnected, setNotConnected] = useState(false);
  useEffect(() => {
    if (online) setNotConnected(false);
  }, [online]);`;

const OFFLINE_ANCHOR = `    if (!online) {
      if (savedOrder) {
        await queueSavedOrderAmend(status ?? "open");
        gate.exit();
        return null;
      }
      await queueOfflineSale(status ?? "open", null, {
        confirmDuplicate: opts?.confirmDuplicate,
        retryCustomerOverride: customerOverride ?? null,
      });
      gate.exit();
      return null;
    }`;
const OFFLINE_NEW = `    if (!online) {
      // Desktop (owner, Nov 28): no queue confusion — when the tab
      // is not connected the order does NOT punch and does NOT
      // queue. A manual save/send shows the "Tab Connect Nahi
      // Hai" popup (cart intact); an auto-save stays silent (the
      // panel stays dirty and the next save lands when the tab
      // reconnects by itself).
      if (!opts?.auto) setNotConnected(true);
      gate.exit();
      return null;
    }`;

const MODAL_ANCHOR = `      {errorModal &&
        createPortal(`;
const MODAL_NEW = `      {notConnected &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
            role="alertdialog"
            aria-modal="true"
            aria-label="Tab Connect Nahi Hai"
          >
            <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-zinc-900 p-6 shadow-2xl">
              <div className="mb-4 flex items-center gap-3">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-red-500/20 text-2xl">
                  ⚠️
                </span>
                <h2 className="text-xl font-bold text-red-400">
                  Tab Connect Nahi Hai
                </h2>
              </div>
              <p className="mb-6 text-base text-zinc-200">
                Signal nahi hai — order abhi nahi jayega. Signal aate
                hi tab khud connect ho jayegi, phir Send dobara
                dabayein.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setNotConnected(false)}
                  className="min-h-[48px] flex-1 rounded-xl bg-orange-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-orange-500 active:bg-orange-700"
                >
                  Connect
                </button>
                <button
                  onClick={() => setNotConnected(false)}
                  className="min-h-[48px] flex-1 rounded-xl bg-zinc-700 px-6 py-3 text-lg font-bold text-white transition hover:bg-zinc-600 active:bg-zinc-800"
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {errorModal &&
        createPortal(`;

let src;
try {
  src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
  process.exit(1);
}

if (src.includes("Tab Connect Nahi Hai")) {
  console.log("Tablet no-signal popup already present — patch skipped.");
  process.exit(0);
}

for (const [name, anchor] of [
  ["error modal state anchor", STATE_ANCHOR],
  ["offline queue branch anchor", OFFLINE_ANCHOR],
  ["error modal render anchor", MODAL_ANCHOR],
]) {
  const count = src.split(anchor).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name} in ${file}, found ${count}. Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

src = src.replace(STATE_ANCHOR, STATE_NEW);
src = src.replace(OFFLINE_ANCHOR, OFFLINE_NEW);
src = src.replace(MODAL_ANCHOR, MODAL_NEW);
writeFileSync(file, src);
console.log("Tablet no-signal popup patched into TillApp.");
