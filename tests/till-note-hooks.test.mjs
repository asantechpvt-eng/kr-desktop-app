// Behavioural tests for patch-till-note-hooks (owner, Dec 12
// 2026 night — 2.55/2.56 till opens to the recovery screen and
// Reload loops; till blocked during business).
//
// Root cause: the order-note feature declared
//   const [orderNoteOpen, setOrderNoteOpen] = useState(false);
// beside its render helper, below TillApp's `if (loading)` early
// return. Cold open: loading renders return before the hook;
// data lands, next render reaches it, React throws "Rendered
// more hooks than during the previous render" into the error
// boundary — deterministically, every Reload. Reproduced in
// jsdom against the patched 2.56 tree (TillApp.tsx:15821).
//
// The patch moves the hook beside the orderNote state, above
// every early return. These tests run the patch against a
// fixture carrying the anchors verbatim and assert: the hook
// lands above the early return, exactly one declaration remains,
// the render helper survives, re-running is a no-op, and anchor
// drift fails closed.
//
// Run: node --test tests/till-note-hooks.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const PATCH = new URL("../scripts/patch-till-note-hooks.mjs", import.meta.url)
  .pathname;

const FIXTURE = `export default function TillApp() {
  const [orderNote, setOrderNote] = useState("");
  const [loading, setLoading] = useState(true);
  if (loading) {
    return <main>Loading the till…</main>;
  }
  const [orderNoteOpen, setOrderNoteOpen] = useState(false);
  function renderOrderNoteInput() {
    return (
      <button aria-expanded={orderNoteOpen} onClick={() => setOrderNoteOpen(!orderNoteOpen)}>
        {orderNote}
      </button>
    );
  }
  return <main>{renderOrderNoteInput()}</main>;
}
`;

function makeFixture(content = FIXTURE) {
  const root = mkdtempSync(join(tmpdir(), "till-note-hooks-"));
  const tillDir = join(root, "apps", "app", "app", "till");
  mkdirSync(tillDir, { recursive: true });
  writeFileSync(join(tillDir, "TillApp.tsx"), content);
  return { root, file: join(tillDir, "TillApp.tsx") };
}

function runPatch(root) {
  return execFileSync("node", [PATCH, root], { encoding: "utf8" });
}

test("hook moves above the loading early return, one declaration", () => {
  const { root, file } = makeFixture();
  runPatch(root);
  const out = readFileSync(file, "utf8");
  const decl = "const [orderNoteOpen, setOrderNoteOpen] = useState(false);";
  assert.equal(out.split(decl).length - 1, 1, "exactly one declaration");
  assert.ok(
    out.indexOf(decl) < out.indexOf("\n  if (loading) {"),
    "declaration is above the early return",
  );
  assert.ok(
    out.indexOf(decl) > out.indexOf('const [orderNote, setOrderNote]'),
    "declaration sits with the orderNote state",
  );
  assert.match(out, /function renderOrderNoteInput\(\) \{/);
  assert.match(out, /aria-expanded=\{orderNoteOpen\}/);
});

test("re-running the patch is a no-op", () => {
  const { root, file } = makeFixture();
  runPatch(root);
  const once = readFileSync(file, "utf8");
  const log = runPatch(root);
  assert.match(log, /already present/);
  assert.equal(readFileSync(file, "utf8"), once);
});

test("anchor drift fails closed and writes nothing", () => {
  const drifted = FIXTURE.replace(
    "const [orderNoteOpen, setOrderNoteOpen] = useState(false);",
    "const [noteOpen, setNoteOpen] = useState(false);",
  );
  const { root, file } = makeFixture(drifted);
  assert.throws(() => runPatch(root));
  assert.equal(readFileSync(file, "utf8"), drifted);
});
