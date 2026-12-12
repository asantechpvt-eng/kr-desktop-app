// Desktop-only: till order-note hooks-order fix (owner, Dec 12
// 2026 night — 2.55/2.56 till opens to the recovery screen and
// Reload loops; till blocked during business).
//
// ROOT CAUSE (reproduced in jsdom against the patched 2.56 tree):
// the order-note feature (POS 6d943415, in pin 2c6be059) declared
//   const [orderNoteOpen, setOrderNoteOpen] = useState(false);
// beside its render helper, ~14,000 lines into TillApp — BELOW
// the `if (loading)` / `if (fatal)` early returns. On a cold
// open the first renders return "Loading the till…" before that
// hook; when the data lands, the next render reaches it and
// React throws "Rendered more hooks than during the previous
// render" into the error boundary. Every Reload replays the
// same cold sequence, so the screen loops forever; clearing the
// WebView cache cannot heal a code bug. Client-side navigation
// with data already loaded never takes the early return, which
// is why staging drives (warm navigation) never saw it.
//
// FIX: move the useState up beside the orderNote state, above
// every early return — the same rule the file itself documents
// at the useMemo above `if (loading)`. No behaviour change: the
// Note button/overlay render exactly as before.
//
// The POS repo carries the same bug (staging/live cold /till
// load) — port the one-line move there; this patch keeps the
// desktop pin unchanged so 2.57 can ship immediately.
//
// Usage: node scripts/patch-till-note-hooks.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs after patch-chunk-recovery (order vs other patches does
// not matter; no other patch touches these lines).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// The late declaration, anchored on the render helper it sits
// above so the match is unique and self-describing.
const LATE =
  "  const [orderNoteOpen, setOrderNoteOpen] = useState(false);\n" +
  "  function renderOrderNoteInput() {";
const LATE_FIXED = "  function renderOrderNoteInput() {";

// The orderNote state in the top hooks area (above every early
// return); the moved declaration lands directly beneath it.
const TOP = '  const [orderNote, setOrderNote] = useState("");';
const TOP_FIXED =
  TOP +
  "\n  // Note overlay open state (desktop patch, Dec 12 2026): this\n" +
  "  // hook MUST live up here with the other state — it was declared\n" +
  "  // beside renderOrderNoteInput, below the `if (loading)` early\n" +
  "  // return, so a cold till open threw \"Rendered more hooks than\n" +
  "  // during the previous render\" and stranded the till on the\n" +
  "  // error screen. See scripts/patch-till-note-hooks.mjs.\n" +
  "  const [orderNoteOpen, setOrderNoteOpen] = useState(false);";

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(`patch-till-note-hooks: ${msg}`);
  process.exit(1);
}

const src = read(tillFile);

// Idempotency: already moved -> skip.
if (src.includes(TOP_FIXED) && !src.includes(LATE)) {
  console.log("Till note hooks-order fix already present — patch skipped.");
  process.exit(0);
}

// Drift checks before writing anything.
if (count(src, LATE) !== 1) {
  fail("late orderNoteOpen declaration anchor drifted.");
}
if (count(src, TOP) !== 1) {
  fail("orderNote state anchor drifted.");
}
if (count(src, "orderNoteOpen") < 3) {
  fail("orderNoteOpen usages missing — refusing to move a dead hook.");
}

writeFileSync(
  tillFile,
  src.replace(LATE, LATE_FIXED).replace(TOP, TOP_FIXED),
);
console.log(
  "TillApp.tsx: orderNoteOpen useState moved above the loading early return.",
);
console.log("Till note hooks-order patch applied.");
