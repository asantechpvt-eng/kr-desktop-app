// Desktop-only: order-note SMALL POPUP (owner order, Dec 12 2026
// ~22:29 PKT, photo from the till after 2.57): "Note waly pr click
// krny sy chota sa popup ajay … is trha to layout khrb ho raha" —
// clicking Note must open a small popup; the old anchored dropdown
// input sat over the strip row and spoiled the layout.
//
// FIX: the Note button stays exactly where it is (compact, amber
// dot when a note is set). Click opens a small centered premium
// popup (fixed overlay — pushes NOTHING: no rail widened, no
// button moved, no font/spacing change anywhere else). The popup
// edits a DRAFT: Save / Enter confirms into orderNote (which then
// saves to orders.online_note and prints on KOT/bill exactly as
// before); Esc (shared escape-stack) or Cancel or backdrop click
// closes WITHOUT saving the change. Focus lands in the input on
// open and returns to the entry field (Code in Classic, search in
// Cards) on close, so the punch flow never stalls.
//
// HOOKS RULE (2.57 crash lesson): the draft useState is declared
// beside orderNote/orderNoteOpen in the top hooks area, and the
// useEscapeToClose registration sits with the other till popup
// registrations — BOTH above the `if (loading)` early return.
// No hook is added below any early return.
//
// Usage: node scripts/patch-note-popup.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs AFTER patch-till-note-hooks (needs orderNoteOpen moved up).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(`patch-note-popup: ${msg}`);
  process.exit(1);
}

let src = read(tillFile);

// Idempotency: popup already present -> skip.
if (src.includes('data-note-popup="true"')) {
  console.log("Note popup already present — patch skipped.");
  process.exit(0);
}

// ---- 1. Draft state beside orderNoteOpen (top hooks area) ----
const OPEN_STATE = "  const [orderNoteOpen, setOrderNoteOpen] = useState(false);";
if (count(src, OPEN_STATE) !== 1) {
  fail("orderNoteOpen state anchor drifted (patch-till-note-hooks must run first).");
}
const OPEN_STATE_FIXED =
  OPEN_STATE +
  "\n  // Note popup draft (desktop patch-note-popup, Dec 12 2026): the\n" +
  "  // popup edits this draft; Save/Enter copies it into orderNote,\n" +
  "  // Esc/Cancel discards it. Declared up here with the other state\n" +
  "  // — never below an early return (2.57 hooks crash lesson).\n" +
  '  const [orderNoteDraft, setOrderNoteDraft] = useState("");';
src = src.replace(OPEN_STATE, OPEN_STATE_FIXED);

// ---- 2. Esc registration with the other till popups ----
const ESC_ANCHOR = `  useEscapeToClose(() => setDuplicateWarning(null), {
    enabled: duplicateWarning !== null,
    disabled: () => duplicateResolving,
    label: "Duplicate order warning",
  });`;
if (count(src, ESC_ANCHOR) !== 1) {
  fail("duplicate-warning escape registration anchor drifted.");
}
const ESC_FIXED =
  ESC_ANCHOR +
  "\n  // Note popup (desktop patch-note-popup): Esc closes it WITHOUT\n" +
  "  // saving the draft change — the draft is simply discarded.\n" +
  "  useEscapeToClose(() => setOrderNoteOpen(false), {\n" +
  "    enabled: orderNoteOpen,\n" +
  '    label: "Order note popup",\n' +
  "  });";
src = src.replace(ESC_ANCHOR, ESC_FIXED);

// ---- 3. Replace renderOrderNoteInput with the popup version ----
const FN_START = "  function renderOrderNoteInput() {";
const FN_END = "\n  const compactDetailSelectCls =";
const startIdx = src.indexOf(FN_START);
const endIdx = src.indexOf(FN_END);
if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
  fail("renderOrderNoteInput span anchors drifted.");
}
const oldFn = src.slice(startIdx, endIdx);
if (!oldFn.includes('placeholder="Note for this order…"')) {
  fail("renderOrderNoteInput span does not hold the note input — refusing.");
}
if (count(src, FN_START) !== 1) {
  fail("renderOrderNoteInput is not unique — refusing.");
}

const NEW_FN = `  function renderOrderNoteInput() {
    // Small centered popup (desktop patch-note-popup, owner order
    // Dec 12 2026 ~22:29): the button stays put; the popup is a
    // fixed overlay that pushes NOTHING. Draft editing — Save /
    // Enter confirms, Esc / Cancel / backdrop discards.
    const focusEntryField = () => {
      const target =
        document.getElementById("classic-entry-code") ??
        document.getElementById("desi-item-search") ??
        document.getElementById("classic-entry-table");
      target?.focus();
    };
    const closeNotePopup = (save: boolean) => {
      if (save) {
        setOrderNote(orderNoteDraft);
        touch();
      }
      setOrderNoteOpen(false);
      focusEntryField();
    };
    return (
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => {
            setOrderNoteDraft(orderNote);
            setOrderNoteOpen(true);
          }}
          aria-expanded={orderNoteOpen}
          aria-label={
            orderNote.trim()
              ? \`Order note set: \${orderNote.trim()} — tap to edit\`
              : "Add an order note"
          }
          title={
            orderNote.trim()
              ? \`Note: \${orderNote.trim()}\`
              : "Note for this order"
          }
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-inset px-2 text-xs text-muted outline-none transition field-focus hover:text-ink focus:ring-2"
        >
          Note
          {orderNote.trim() ? (
            <span
              className="h-1.5 w-1.5 rounded-full bg-amber-500"
              aria-hidden="true"
            />
          ) : null}
        </button>
        {orderNoteOpen ? (
          <div
            data-note-popup="true"
            role="dialog"
            aria-modal="true"
            aria-label="Order note"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
            onClick={() => closeNotePopup(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-line bg-panel p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-sm font-semibold text-ink">Order note</h2>
                <span className="text-[11px] text-faint">
                  Prints on the KOT and bill
                </span>
              </div>
              <input
                type="text"
                value={orderNoteDraft}
                autoFocus
                onChange={(e) => setOrderNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    closeNotePopup(true);
                  }
                }}
                placeholder="Note for this order…"
                aria-label="Order note — a note for the kitchen and the bill"
                maxLength={500}
                className="mt-3 h-9 w-full rounded-lg border border-line bg-inset px-3 text-sm text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2"
              />
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => closeNotePopup(false)}
                  className="flex h-8 items-center rounded-lg border border-line bg-inset px-3 text-xs font-medium text-muted outline-none transition field-focus hover:text-ink focus:ring-2"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => closeNotePopup(true)}
                  className="flex h-8 items-center rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white outline-none transition hover:bg-amber-500 focus:ring-2"
                >
                  Save note
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }`;

src = src.slice(0, startIdx) + NEW_FN + src.slice(endIdx);

writeFileSync(tillFile, src);
console.log(
  "TillApp.tsx: Note button now opens a small centered popup (draft + Save/Esc).",
);
console.log("Note popup patch applied.");
