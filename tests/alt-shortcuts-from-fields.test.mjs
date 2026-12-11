// Alt shortcuts fire from inside fields (owner, Dec 12 2026):
// Alt+V (View all — today's orders) did nothing with the cursor in
// the Code field (or any other field), in Classic and in Cards.
//
// Root cause: both Alt handlers carried a typing guard — Classic
// routed Alt+letter only when NOT typing, Cards returned early when
// the target was INPUT/TEXTAREA/SELECT/contentEditable. Alt+letter
// never types into a field (the browser inserts no character for an
// Alt combo; Ctrl+Alt/AltGr is already excluded), so the guard only
// swallowed the shortcut. The fix removes it for Alt combos only.
//
// What must NOT change: bare keys that DO type (+/-/Delete, numpad
// digits, Enter on the Recent strip) keep their typing guards;
// modal/panel/dialog guards keep owning the keyboard; the Saved
// Orders Up/Down handler still leaves native arrows to text fields.
//
// Run: node --test tests/alt-shortcuts-from-fields.test.mjs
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

test("Classic: Alt+letter routes without a typing guard", () => {
  assert.match(entry, /\} else if \(e\.altKey\) \{\s*\n/);
  assert.doesNotMatch(entry, /else if \(e\.altKey && !typing\)/);
  // The branch still resolves through the Alt map.
  const altBranch = entry.slice(entry.indexOf("} else if (e.altKey) {"));
  assert.match(
    altBranch.slice(0, 600),
    /id = ALT_KEYS\[e\.key\.toLowerCase\(\)\] \?\? null;/,
  );
});

test("Classic: keys that type keep their typing guards", () => {
  // Numpad 4/6 (digits must type in Code/Qty/Tendered).
  assert.match(entry, /!e\.altKey &&\s*\n\s*!typing &&\s*\n\s*\(e\.code === "Numpad4"/);
  // Enter on the Recent strip.
  assert.match(
    entry,
    /if \(!e\.altKey && !typing && e\.key === "Enter" && st\.recentSel !== null\)/,
  );
  // Delete deletes text in a field, never a line.
  assert.match(entry, /else if \(e\.key === "Delete" && !typing\) id = "line-delete";/);
  // Plus/minus still only from entry fields / outside typing.
  assert.match(entry, /else if \(!e\.altKey && \(!typing \|\| entryField\)\) \{/);
});

test("Classic: modal/panel guards still own the keyboard", () => {
  assert.match(entry, /if \(st\.overlaysOpen\) return;/);
  assert.match(
    entry,
    /if \(document\.documentElement\.style\.overflow === "hidden"\) return;/,
  );
  // F1/F2 already fired from fields — unchanged.
  assert.match(entry, /Function keys work from fields too/);
});

test("Cards: Alt+R/V/W/T handler has no typing early-return", () => {
  const start = popups.indexOf("Cards gets the popup shortcuts");
  assert.ok(start !== -1, "Cards Alt handler comment not found");
  const end = popups.indexOf(
    "openRecentAll is a hoisted function declaration",
    start,
  );
  assert.ok(end !== -1, "Cards Alt handler end marker not found");
  const handler = popups.slice(start, end);
  assert.doesNotMatch(handler, /tagName === "INPUT"/);
  assert.doesNotMatch(handler, /isContentEditable/);
  // The five bindings are still there, Alt+V opens View all.
  assert.match(handler, /if \(k !== "r" && k !== "v" && k !== "w" && k !== "t" && k !== "h"\) return;/);
  assert.match(handler, /else if \(k === "v"\) void openRecentAll\(\);/);
  // Scroll-lock + open-dialog guards still own the keyboard.
  assert.match(
    handler,
    /if \(document\.documentElement\.style\.overflow === "hidden"\) return;/,
  );
  assert.match(handler, /savedOrdersOpen \|\|/);
  assert.match(handler, /recentAllOpen \|\|/);
});

test("Cards: Saved Orders Up/Down still leaves native arrows to fields", () => {
  // The Up/Down handler deliberately returns early when the target
  // is a text field — that guard must survive the Alt fix.
  const start = popups.indexOf("Up/Down move the selected");
  assert.ok(start !== -1, "Saved Orders Up/Down handler not found");
  const region = popups.slice(start, start + 1200);
  assert.match(region, /t\.tagName === "INPUT"/);
});
