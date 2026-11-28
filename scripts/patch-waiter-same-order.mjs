// Desktop-only waiter same-order guard (owner, Nov 29 2026 —
// "waiter agr ghlti sy baijy wo same order to usy tab pr e popup
// ajay k ye phly apny same punch kia hua h ta k duplicate na ho
// jay": if the waiter mistakenly sends the same order again, a
// popup on the tablet must say he already punched it, so no
// duplicate happens).
//
// THE GAP: the server double-send guard spans 60s and the
// offline guard (lib/offline-duplicate-guard.ts) only sees
// still-queued ops. On the desktop till every send lands at
// once, so an order re-punched identical on the same table a
// few minutes later created a second order silently. This patch
// adds the device-side memory that closes it:
//
//   * lib/waiter-same-order-guard.ts (new, + its unit test):
//     every successful waiter send leaves a fingerprint (table
//     + line keys + total + order number + time) in
//     localStorage; findWaiterSameOrder compares the outgoing
//     cart against the last 10 minutes — same table + identical
//     lines + same total (the identical case of
//     offlineLinesMatchWithTotal).
//   * WaiterApp: sendRound checks BEFORE anything is sent or
//     queued. A match shows the Roman Urdu popup ("Ye same
//     order aap pehle bhej chuke hain" + order number/time):
//     "Cancel karein" (default focus; Esc/× too) sends nothing
//     and the cart stays intact; "Dobara bhejein" sends anyway
//     (a genuine second round). No match → zero friction. The
//     guard only ever asks — punching is never blocked. Every
//     successful send (create, round, queued) records its
//     fingerprint. Till/cashier flow untouched; slips/print
//     untouched.
//
// Desktop builds only — the live web POS is never patched.
//
// Usage: node scripts/patch-waiter-same-order.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const waiterFile = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");
const libFile = join(posRepo, "apps", "app", "lib", "waiter-same-order-guard.ts");
const testFile = join(posRepo, "apps", "app", "lib", "waiter-same-order-guard.test.ts");

const LIB_SOURCE = `// Waiter same-order guard (owner, Nov 29 2026 — "waiter agr ghlti
// sy baijy wo same order to usy tab pr e popup ajay k ye phly apny
// same punch kia hua h ta k duplicate na ho jay": if the waiter
// mistakenly sends the same order again, a popup on the tablet
// must say he already punched it, so no duplicate happens).
//
// THE GAP: the server double-send guard spans 60s, and the
// offline guard (lib/offline-duplicate-guard.ts) only sees
// still-queued ops. An order that LANDED — on the desktop till
// every send lands at once — and is then manually re-punched
// identical on the same table a few minutes later creates a
// second order silently. This module is the device-side memory
// that closes it: every successful waiter send leaves a small
// fingerprint (table + line keys + total + order number + time)
// in localStorage; before the next send, the outgoing cart is
// compared against the last 10 minutes of fingerprints. An
// identical hit on the SAME table asks the waiter first
// ("Dobara bhejein" / "Cancel karein") — it never blocks
// outright, and a different order never triggers it.
//
// The comparison mirrors the identical case of
// offlineLinesMatchWithTotal (same line-key multiset + same
// total) so this layer agrees with the server and offline
// guards on what "the same order" means. Only waiter-logic is
// imported, keeping this module dependency-light.

import {
  waiterDuplicateLineKeys,
  type WaiterDuplicateLine,
} from "./waiter-logic.ts";

/** How far back a sent order still counts as "just punched"
 *  (owner, Nov 29 2026): 10 minutes. */
export const WAITER_SAME_ORDER_WINDOW_MS = 10 * 60 * 1000;

export const WAITER_SENT_ORDERS_STORAGE_KEY = "asantech.waiter.sentOrders.v1";

const MAX_ENTRIES = 40;

export interface WaiterSentOrderFingerprint {
  tableId: string;
  tableName: string | null;
  lineKeys: string[];
  grandTotalPaisa: number;
  orderNumber: number | null;
  sentAtMs: number;
}

export interface WaiterSentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isFingerprint(v: unknown): v is WaiterSentOrderFingerprint {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.tableId === "string" &&
    (typeof e.tableName === "string" || e.tableName === null) &&
    Array.isArray(e.lineKeys) &&
    e.lineKeys.every((k) => typeof k === "string") &&
    typeof e.grandTotalPaisa === "number" &&
    (typeof e.orderNumber === "number" || e.orderNumber === null) &&
    typeof e.sentAtMs === "number"
  );
}

export function readWaiterSentOrders(
  storage: WaiterSentStorage,
): WaiterSentOrderFingerprint[] {
  try {
    const raw = storage.getItem(WAITER_SENT_ORDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isFingerprint);
  } catch {
    return [];
  }
}

function prune(
  entries: WaiterSentOrderFingerprint[],
  nowMs: number,
): WaiterSentOrderFingerprint[] {
  return entries
    .filter((e) => nowMs - e.sentAtMs <= WAITER_SAME_ORDER_WINDOW_MS)
    .slice(-MAX_ENTRIES);
}

/** Remember one successful send. Best-effort: a storage failure
 *  must never break the send (callers wrap in try/catch too). */
export function recordWaiterSentOrder(
  storage: WaiterSentStorage,
  args: {
    tableId: string;
    tableName: string | null;
    lines: WaiterDuplicateLine[];
    grandTotalPaisa: number;
    orderNumber: number | null;
    sentAtMs?: number;
  },
): void {
  const sentAtMs = args.sentAtMs ?? Date.now();
  const entry: WaiterSentOrderFingerprint = {
    tableId: args.tableId,
    tableName: args.tableName,
    lineKeys: waiterDuplicateLineKeys(args.lines),
    grandTotalPaisa: args.grandTotalPaisa,
    orderNumber: args.orderNumber,
    sentAtMs,
  };
  const next = prune([...readWaiterSentOrders(storage), entry], sentAtMs);
  storage.setItem(WAITER_SENT_ORDERS_STORAGE_KEY, JSON.stringify(next));
}

/** Identical = same line-key multiset (order-free, qty inside the
 *  key) AND the same total — the identical case of
 *  offlineLinesMatchWithTotal. A subset/superset is a changed
 *  cart, never a re-punch. */
function sameOrderIdentical(
  wantedKeys: string[],
  wantedTotalPaisa: number,
  entry: WaiterSentOrderFingerprint,
): boolean {
  if (wantedKeys.length === 0 || entry.lineKeys.length === 0) return false;
  if (wantedKeys.length !== entry.lineKeys.length) return false;
  if (Number(wantedTotalPaisa) !== Number(entry.grandTotalPaisa)) return false;
  const counts = new Map<string, number>();
  for (const k of wantedKeys) counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const k of entry.lineKeys) {
    const n = counts.get(k) ?? 0;
    if (n === 0) return false;
    counts.set(k, n - 1);
  }
  return true;
}

/** The most recent fingerprint inside the window that is the
 *  SAME order (same table + identical lines + same total), or
 *  null to send normally with zero friction. */
export function findWaiterSameOrder(
  storage: WaiterSentStorage,
  args: {
    tableId: string;
    lines: WaiterDuplicateLine[];
    grandTotalPaisa: number;
    nowMs?: number;
  },
): WaiterSentOrderFingerprint | null {
  const nowMs = args.nowMs ?? Date.now();
  const wantedKeys = waiterDuplicateLineKeys(args.lines);
  if (wantedKeys.length === 0) return null;
  let best: WaiterSentOrderFingerprint | null = null;
  for (const entry of readWaiterSentOrders(storage)) {
    if (entry.tableId !== args.tableId) continue;
    if (nowMs - entry.sentAtMs > WAITER_SAME_ORDER_WINDOW_MS) continue;
    if (!sameOrderIdentical(wantedKeys, args.grandTotalPaisa, entry)) continue;
    if (!best || entry.sentAtMs > best.sentAtMs) best = entry;
  }
  return best;
}
`;

const TEST_SOURCE = `// Waiter same-order guard — unit tests (owner, Nov 29 2026):
// the device-side memory that asks before a re-punched identical
// order goes out. Identical (same table + same lines + same
// total, inside 10 minutes) warns; anything different sends
// normally. Static imports only (no top-level await).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WAITER_SAME_ORDER_WINDOW_MS,
  findWaiterSameOrder,
  readWaiterSentOrders,
  recordWaiterSentOrder,
  type WaiterSentStorage,
} from "./waiter-same-order-guard.ts";

function fakeStorage(): WaiterSentStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

const NOW = 1_700_000_000_000;
const LINES = [
  { itemId: "roti", variantId: null, qty: 2, addons: [] },
  {
    itemId: "karahi",
    variantId: "v1",
    qty: 1,
    addons: [{ id: "extra-ghee", qty: 1 }],
  },
];
const TOTAL = 125000;

function seed(
  storage: WaiterSentStorage,
  overrides: Partial<Parameters<typeof recordWaiterSentOrder>[1]> = {},
) {
  recordWaiterSentOrder(storage, {
    tableId: "t1",
    tableName: "G1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    orderNumber: 42,
    sentAtMs: NOW - 60_000,
    ...overrides,
  });
}

test("identical re-punch on the same table inside the window warns", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.ok(hit);
  assert.equal(hit.orderNumber, 42);
  assert.equal(hit.tableName, "G1");
});

test("line order does not matter", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: [...LINES].reverse(),
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.ok(hit);
});

test("different quantity does not warn", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: [
      { itemId: "roti", variantId: null, qty: 3, addons: [] },
      LINES[1],
    ],
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("different item does not warn", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: [
      { itemId: "naan", variantId: null, qty: 2, addons: [] },
      LINES[1],
    ],
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("different addon does not warn", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: [
      LINES[0],
      { itemId: "karahi", variantId: "v1", qty: 1, addons: [] },
    ],
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("different table does not warn", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t2",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("same lines at a different total does not warn", () => {
  const storage = fakeStorage();
  seed(storage);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL + 100,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("older than the window does not warn", () => {
  const storage = fakeStorage();
  seed(storage, { sentAtMs: NOW - WAITER_SAME_ORDER_WINDOW_MS - 1 });
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("at the window edge it still warns", () => {
  const storage = fakeStorage();
  seed(storage, { sentAtMs: NOW - WAITER_SAME_ORDER_WINDOW_MS });
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.ok(hit);
});

test("empty storage never warns", () => {
  const hit = findWaiterSameOrder(fakeStorage(), {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("corrupt storage never warns and never throws", () => {
  const storage = fakeStorage();
  storage.setItem("asantech.waiter.sentOrders.v1", "{not json");
  assert.equal(readWaiterSentOrders(storage).length, 0);
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.equal(hit, null);
});

test("newest match wins", () => {
  const storage = fakeStorage();
  seed(storage, { orderNumber: 40, sentAtMs: NOW - 120_000 });
  seed(storage, { orderNumber: 41, sentAtMs: NOW - 30_000 });
  const hit = findWaiterSameOrder(storage, {
    tableId: "t1",
    lines: LINES,
    grandTotalPaisa: TOTAL,
    nowMs: NOW,
  });
  assert.ok(hit);
  assert.equal(hit.orderNumber, 41);
});

test("record prunes entries older than the window", () => {
  const storage = fakeStorage();
  seed(storage, { sentAtMs: NOW - WAITER_SAME_ORDER_WINDOW_MS - 1000 });
  seed(storage, { sentAtMs: NOW });
  const entries = readWaiterSentOrders(storage);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].sentAtMs, NOW);
});
`;

const EDITS = [
  // 1. Import the guard helpers.
  [
    `import {
  findOfflineWaiterDuplicate,
  waiterQueuedOpToCandidate,
  type OfflineDuplicateCandidate,
} from "@/lib/offline-duplicate-guard";`,
    `import {
  findOfflineWaiterDuplicate,
  waiterQueuedOpToCandidate,
  type OfflineDuplicateCandidate,
} from "@/lib/offline-duplicate-guard";
import {
  findWaiterSameOrder,
  recordWaiterSentOrder,
} from "@/lib/waiter-same-order-guard";`,
  ],
  // 2. Popup state + confirm bypass ref + Esc-to-cancel.
  [
    `  const confirmDuplicateNextRef = useRef(false);`,
    `  const confirmDuplicateNextRef = useRef(false);
  // Same-order guard (owner, Nov 29 2026): an identical re-punch
  // on the same table within 10 minutes of a successful send asks
  // first (lib/waiter-same-order-guard). "Dobara bhejein" sets the
  // ref — read-and-reset in sendRound, consumed exactly once by
  // the retry it was meant for (the confirmDuplicateNextRef
  // pattern). Esc cancels (sends nothing, cart intact).
  const [sameOrderWarning, setSameOrderWarning] = useState<{
    orderNumber: number | null;
    tableName: string | null;
    grandTotalPaisa: number;
    sentAtMs: number;
  } | null>(null);
  const sameOrderConfirmedRef = useRef(false);
  useEffect(() => {
    if (!sameOrderWarning) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSameOrderWarning(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sameOrderWarning]);`,
  ],
  // 3. The check + the success recorder, at the top of the
  //    committed send (lines/opLines built, nothing sent yet).
  [
    `    const opLines = cartToOpLines();
    const myName = me?.name || readWaiterSnapshot()?.myName || null;`,
    `    const opLines = cartToOpLines();
    // Same-order guard (owner, Nov 29 2026): before anything is
    // sent or queued, compare this cart against the orders this
    // device successfully sent in the last 10 minutes
    // (lib/waiter-same-order-guard). An identical hit on this
    // table asks the waiter — nothing goes out, the cart + draft
    // stay intact, and "Dobara bhejein" re-runs this send past
    // the check exactly once. No hit → the send proceeds
    // byte-for-byte as before. recordSent remembers every
    // successful send (the setNotice points below) so the next
    // identical punch is caught even after the order landed.
    const sentTotalPaisa = computeBill(
      waiterRoundsBillInput([opLines], billingOpts()),
    ).grandTotalPaisa;
    const recordSent = (orderNumber: number | null) => {
      try {
        recordWaiterSentOrder(localStorage, {
          tableId: table.id,
          tableName: table.name,
          lines,
          grandTotalPaisa: sentTotalPaisa,
          orderNumber,
        });
      } catch {
        /* best-effort — a storage failure never breaks a send */
      }
    };
    const sameOrderConfirmed = sameOrderConfirmedRef.current;
    sameOrderConfirmedRef.current = false;
    if (!sameOrderConfirmed) {
      let sameOrder: ReturnType<typeof findWaiterSameOrder> = null;
      try {
        sameOrder = findWaiterSameOrder(localStorage, {
          tableId: table.id,
          lines,
          grandTotalPaisa: sentTotalPaisa,
        });
      } catch {
        sameOrder = null;
      }
      if (sameOrder) {
        setSameOrderWarning({
          orderNumber: sameOrder.orderNumber,
          tableName: sameOrder.tableName,
          grandTotalPaisa: sameOrder.grandTotalPaisa,
          sentAtMs: sameOrder.sentAtMs,
        });
        setBusy(false);
        sendRoundInFlightRef.current = false;
        return;
      }
    }
    const myName = me?.name || readWaiterSnapshot()?.myName || null;`,
  ],
  // 4a. Record: queued round amended into a local order.
  [
    `          setNotice(
            atTill
              ? \`✓ Till par pahuncha — \${table.name} · net aate hi server par jayega.\`
              : \`✓ Round save ho gaya — \${table.name} · net aate hi kitchen ko jayega.\`,
          );`,
    `          setNotice(
            atTill
              ? \`✓ Till par pahuncha — \${table.name} · net aate hi server par jayega.\`
              : \`✓ Round save ho gaya — \${table.name} · net aate hi kitchen ko jayega.\`,
          );
          recordSent(null);`,
  ],
  // 4b. Record: round landed on the server order.
  [
    `        setNotice(\`✓ Round sent to the kitchen — order #\${data.order.order_number} · \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);`,
    `        setNotice(\`✓ Round sent to the kitchen — order #\${data.order.order_number} · \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);
        recordSent(data.order.order_number);`,
  ],
  // 4c. Record: new order landed.
  [
    `        setNotice(\`✓ Order #\${data.order.order_number} sent to the kitchen — \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);`,
    `        setNotice(\`✓ Order #\${data.order.order_number} sent to the kitchen — \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);
        recordSent(data.order.order_number);`,
  ],
  // 4d. Record: round queued offline.
  [
    `            setNotice(
              offlineSendNotice({
                atTill,
                tableName: table.name,
                orderNumber: activeOrder.order_number,
                isRound: true,
              }),
            );`,
    `            setNotice(
              offlineSendNotice({
                atTill,
                tableName: table.name,
                orderNumber: activeOrder.order_number,
                isRound: true,
              }),
            );
            recordSent(activeOrder.order_number);`,
  ],
  // 4e. Record: new order queued offline.
  [
    `            setNotice(
              offlineSendNotice({ atTill, tableName: table.name, isRound: false }),
            );`,
    `            setNotice(
              offlineSendNotice({ atTill, tableName: table.name, isRound: false }),
            );
            recordSent(null);`,
  ],
  // 5. "Dobara bhejein" handler.
  [
    `  function confirmCrossTableNewOrder() {
    if (!crossTableWarning || crossTableResolving) return;
    setCrossTableWarning(null);
    confirmDuplicateNextRef.current = true;
    void sendRound();
  }`,
    `  function confirmCrossTableNewOrder() {
    if (!crossTableWarning || crossTableResolving) return;
    setCrossTableWarning(null);
    confirmDuplicateNextRef.current = true;
    void sendRound();
  }

  // Same-order guard (owner, Nov 29 2026): "Dobara bhejein" —
  // the waiter confirmed this really is a new send; re-run
  // sendRound past the check exactly once (cart + draft intact,
  // the same draft under the same clientRef).
  function confirmSameOrderResend() {
    if (!sameOrderWarning) return;
    setSameOrderWarning(null);
    sameOrderConfirmedRef.current = true;
    void sendRound();
  }`,
  ],
  // 6. The popup, right after the cross-table dialog.
  [
    `        </Modal>
      )}

      {/* ------- Item cancellation reason (owner order Nov 21,`,
    `        </Modal>
      )}

      {/* ------- Same-order guard (owner, Nov 29 2026): this cart
          is identical to an order sent minutes ago on this table
          — ask before it goes, never block. "Cancel karein" is
          the safe default (focused; Esc/× cancel too — nothing
          sends, the cart stays); "Dobara bhejein" is the genuine
          second round. Copy is Roman Urdu like the cross-table
          dialog above. ------- */}
      {sameOrderWarning && (
        <Modal>
          <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-label="Ye same order aap pehle bhej chuke hain"
              className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-zinc-900 p-6 shadow-2xl"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-2xl">
                  ⚠️
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xl font-bold text-amber-400">
                    Ye same order aap pehle bhej chuke hain
                    {sameOrderWarning.orderNumber ? \` — #\${sameOrderWarning.orderNumber}\` : ""}
                  </h2>
                  <p className="mt-2 text-base text-zinc-200">
                    {sameOrderWarning.tableName ?? "Is table"} par yehi items{" "}
                    {new Date(sameOrderWarning.sentAtMs).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    par bheje thay · {formatPaisa(sameOrderWarning.grandTotalPaisa)}
                  </p>
                  <p className="mt-2 text-base text-zinc-300">
                    Agar ye ghalti se dobara punch hua hai to Cancel karein — order nahi jayega.
                  </p>
                  <p className="mt-1 text-base text-zinc-300">
                    Agar ye naya round hai to &apos;Dobara bhejein&apos; dabayein.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSameOrderWarning(null)}
                  aria-label="Close"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-zinc-600 bg-zinc-800 text-base leading-none text-zinc-100 transition hover:bg-zinc-700 active:scale-95"
                >
                  ✕
                </button>
              </div>
              <div className="mt-5 space-y-3">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setSameOrderWarning(null)}
                  className="min-h-[48px] w-full rounded-xl bg-amber-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-amber-500"
                >
                  Cancel karein
                </button>
                <button
                  type="button"
                  onClick={() => confirmSameOrderResend()}
                  className="min-h-[48px] w-full rounded-xl border border-zinc-600 bg-zinc-800 px-6 py-3 text-lg font-bold text-zinc-100 transition hover:bg-zinc-700"
                >
                  Dobara bhejein
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* ------- Item cancellation reason (owner order Nov 21,`,
  ],
];

let src;
try {
  src = readFileSync(waiterFile, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${waiterFile}: ${e.message}`);
  process.exit(1);
}

if (src.includes("waiter-same-order-guard")) {
  console.log("Waiter same-order guard already present — skipped.");
  process.exit(0);
}

for (const [find] of EDITS) {
  const count = src.split(find).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected 1x): ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [find, replace] of EDITS) {
  src = src.split(find).join(replace);
}

if (!existsSync(libFile)) writeFileSync(libFile, LIB_SOURCE);
if (!existsSync(testFile)) writeFileSync(testFile, TEST_SOURCE);
writeFileSync(waiterFile, src);
console.log("Waiter same-order guard patch applied.");
