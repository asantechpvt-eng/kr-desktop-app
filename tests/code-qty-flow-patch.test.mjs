// Cross-check: patch-classic-entry and patch-classic-entry-gap must
// agree on the Added-note line they share.
//
// Regression caught Dec 12 2026 (code → Qty flow): the entry patch
// changed the note line to render the pending item
// ("Pending: <name> — set the quantity, Enter adds it"), and the gap
// patch's NOTE_ANCHOR still expected the old line — the gap patch
// failed until its anchor was updated to the same line. If either
// script changes that line again without the other, the 40-patch
// sequence breaks.
//
// Run: node --test tests/code-qty-flow-patch.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const entry = readFileSync(
  new URL("../scripts/patch-classic-entry.mjs", import.meta.url),
  "utf8",
);
const gap = readFileSync(
  new URL("../scripts/patch-classic-entry-gap.mjs", import.meta.url),
  "utf8",
);

test("entry patch emits the note line the gap patch anchors on", () => {
  // Both scripts build TSX inside JS template literals, so the
  // backticks and ${...} in the emitted line are backslash-escaped
  // in the script source. The exact escaped line must appear in
  // both files — that is the coupling.
  const pendingLine =
    "? \\`Pending: \\${pendingCodeItem.name} — set the quantity, Enter adds it\\`";
  assert.ok(
    entry.includes(pendingLine),
    "patch-classic-entry no longer emits the pending note line",
  );
  assert.ok(
    gap.includes(pendingLine),
    "patch-classic-entry-gap NOTE_ANCHOR / chip drifted from patch-classic-entry output",
  );
});

test("entry patch: Code Enter pends, Qty Enter adds, Code keeps focus", () => {
  assert.match(entry, /pendCodeItem\(target\.item\)/);
  assert.match(entry, /if \(pendingCodeItem\) \{\s+const item = pendingCodeItem;\s+setPendingCodeItem\(null\);\s+addEntryItem\(item\);/);
  assert.match(entry, /useEffect\(\(\) => \{\s+codeRef\.current\?\.focus\(\);\s+\}, \[\]\)/);
  // The old one-Enter-add must be gone from submitCode.
  const submitCode = entry.slice(entry.indexOf("const submitCode"));
  assert.doesNotMatch(
    submitCode.slice(0, submitCode.indexOf("const onCodeKeyDown")),
    /addEntryItem\(target\.item\)/,
  );
});

test("gap patch: its overlay chip shows the pending item, not a second chip", () => {
  const pendingLine =
    "? \\`Pending: \\${pendingCodeItem.name} — set the quantity, Enter adds it\\`";
  assert.ok(
    gap.includes(pendingLine),
    "gap patch overlay chip no longer renders the pending item",
  );
});
