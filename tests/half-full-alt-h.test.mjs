// Half / Full shortcut Alt+H (owner, Dec 12 2026): one key toggles
// the portion Half ↔ Full, and the shortcut is written tiny next
// to the control.
//
// Architecture (reconciliation, Dec 11 2026): Alt+letter keys are
// owned by the desktop patch, never by the POS — the POS must not
// grow a second Alt handler (double-fire on the desktop build) or
// hint labels (double-label). So everything here lives in the two
// patch scripts, and the POS side only records the key in
// lib/classic-shortcuts.ts DESKTOP_CLASSIC_SHORTCUT_KEYS (pinned
// by the POS-side classic-shortcuts tests: Alt+letter routes to
// "none" there).
//
// What exists and what this adds:
//  - Classic handler already existed (patch-classic-entry.mjs,
//    ALT_KEYS h → "portion", toggles the SELECTED line; the Alt
//    branch fires from fields too since c8b0630). This adds only
//    the tiny "Alt+H" label by the Portion column header.
//  - Cards had NO Alt+H at all (its handler only knew R/V/W/T).
//    This adds the handler (toggles the LAST line — Cards has no
//    selected line; the last line is the one the cashier just
//    added) plus the tiny "Alt+H" label on that line's toggle.
//
// Guards that must survive: both handlers stand down when a
// modal/panel/dialog is open; Alt+H never fires for a weight
// line or a line with no portion (per-piece items); Classic and
// Cards never both handle the same press (Cards stands down in
// Classic; the Classic handler lives in ClassicTillView only).
// The patch scripts assert each anchor exactly once at apply
// time, so a POS drift fails mirror-CI loudly instead of
// silently dropping the labels.
//
// Run: node --test tests/half-full-alt-h.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const entry = readFileSync(
  new URL("../scripts/patch-classic-entry.mjs", import.meta.url),
  "utf8",
);
const popups = readFileSync(
  new URL("../scripts/patch-order-popups.mjs", import.meta.url),
  "utf8",
);

test("Classic: Alt+H is in the Alt map and toggles the selected line", () => {
  assert.match(entry, /h: "portion",/);
  assert.match(entry, /case "portion": \{/);
  // Selected line, real item, not by weight, not per-piece-only.
  const portionCase = entry.slice(entry.indexOf('case "portion": {'));
  assert.match(
    portionCase.slice(0, 700),
    /const line = cartLines\.find\(\(l\) => l\.key === selectedLineKey\);/,
  );
  assert.match(portionCase.slice(0, 700), /!line\.byWeight &&/);
  assert.match(portionCase.slice(0, 700), /!isPerPieceOnly\(line\.item\.name\)/);
  assert.match(
    portionCase.slice(0, 700),
    /\(onSetClassicPortion \?\? onSetPortion\)\(\s*line\.key,\s*cur === "Half" \? "Full" : "Half",?\s*\)/,
  );
  // The Alt branch fires from fields (no typing guard on Alt).
  assert.match(entry, /\} else if \(e\.altKey\) \{\s*\n/);
  // Listed in the F1 Shortcuts list.
  assert.match(entry, /\["Alt \+ H", "Half \/ Full — selected line"\]/);
});

test("Classic: tiny Alt+H label by the Portion column header", () => {
  const start = entry.indexOf("Half / Full shortcut label");
  assert.ok(start !== -1, "Portion-header label edit not found");
  const edit = entry.slice(start, start + 900);
  assert.match(
    edit,
    /\{h === "Portion" \? \(\s*\n\s*<span className="ml-1 text-\[10px\] font-semibold opacity-60">Alt\+H<\/span>\s*\n\s*\) : null\}/,
  );
  // Plain span, not KEY_SPAN(...) — the hint sits inside a
  // ternary, where KEY_SPAN's leading {" "} would be a syntax
  // error; the ml-1 margin gives the gap instead.
  // One label for the column — not one per row button.
  assert.doesNotMatch(edit, /ClassicBillRow/);
  // The edit anchors on the exact POS header line.
  assert.match(edit, /\{h\}\n\s*<\/span>/);
});

test("Cards: Alt+H toggles the last line, same guards as Classic", () => {
  const start = popups.indexOf("Cards gets the popup shortcuts");
  assert.ok(start !== -1, "Cards Alt handler comment not found");
  const end = popups.indexOf(
    "openRecentAll is a hoisted function declaration",
    start,
  );
  assert.ok(end !== -1, "Cards Alt handler end marker not found");
  const handler = popups.slice(start, end);
  assert.match(
    handler,
    /if \(k !== "r" && k !== "v" && k !== "w" && k !== "t" && k !== "h"\) return;/,
  );
  assert.match(handler, /else if \(k === "h"\) \{/);
  const hBranch = handler.slice(handler.indexOf('else if (k === "h") {'));
  // Last line is the target — Cards has no selected line.
  assert.match(hBranch, /const last = cartLines\[cartLines\.length - 1\];/);
  // Guards: real item, not by weight, current portion exists
  // (portionOfSnapshot is null for per-piece items).
  assert.match(hBranch, /last && last\.item && !last\.byWeight/);
  assert.match(
    hBranch,
    /portionOfSnapshot\(last\.variantName, last\.item\.variants, last\.item\.name\)/,
  );
  assert.match(
    hBranch,
    /if \(last && cur\) onSetPortion\(last\.key, cur === "Half" \? "Full" : "Half"\);/,
  );
  // Dialogs still keep their keys; no typing guard on Alt.
  assert.match(handler, /savedOrdersOpen \|\|/);
  assert.doesNotMatch(handler, /tagName === "INPUT"/);
});

test("Cards: tiny Alt+H label on the last line's portion toggle only", () => {
  const start = popups.indexOf("Half / Full shortcut label");
  assert.ok(start !== -1, "Cards portion-toggle label edit not found");
  const edit = popups.slice(start, start + 1200);
  assert.match(edit, /\(\{portion\}\) ·\{" "\}/);
  assert.match(
    edit,
    /l\.key === cartLines\[cartLines\.length - 1\]\?\.key \? \(/,
  );
  assert.match(edit, /text-\[10px\] font-semibold no-underline opacity-60/);
  assert.match(edit, /Alt\+H/);
});

test("No double-fire: Cards handler stands down in Classic", () => {
  const start = popups.indexOf("Cards gets the popup shortcuts");
  const handler = popups.slice(
    start,
    popups.indexOf("openRecentAll is a hoisted function declaration", start),
  );
  assert.match(handler, /if \(isClassic\) return;/);
});
