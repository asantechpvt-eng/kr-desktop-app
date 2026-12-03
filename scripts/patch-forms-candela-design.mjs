// Desktop-only Candela form density (owner, Dec 3 2026 ~04:15 PKT:
// "jasy ham forms k design candela type kiye hn wasy e kkr desktop
// app m kro" — the data-entry forms in the desktop app get the same
// Candela-type design as the retail forms).
//
// Design language mirrored from the retail work (read-only
// reference: asantech-pos retail-neat + retail-product-form in
// globals.css, commits db7ee72c/55bc1cff/b10f9d83): compact,
// professional, premium — small font, tight spacing, clean
// sections. The retail density is a CSS scale over the shared
// ui.tsx tokens (.field-inset fields, .btn-primary, .panel-sheen
// cards, tables); this patch applies the same scale to the KKR
// desktop build, scoped to a `desktop-candela` class:
//
//   fields (.field-inset)  30px min-height, 13px font, tight
//                          padding (retail product-form tier)
//   labels                 12px
//   primary buttons        40px floor, 13px font (retail-neat)
//   cards (.panel-sheen)   16px padding, 14px headings
//   page titles (h1)       18px
//   tables                 6px/8px cells, 12px text
//
// Scope wiring (presentation only — no field, button or behaviour
// changes anywhere):
//   1. ui.tsx: btnCls gains the `btn-primary` hook class (the
//      retail tree's token already carries it) so the CSS can
//      target primary buttons. Pure class addition.
//   2. AppShell: the content column gains `desktop-candela` on
//      every route EXCEPT the till and the touch order-taking
//      surfaces (waiter, my-section, kds, rider, self-orders)
//      and the retail shell — the cashier till screens
//      (Classic/Cards, bill panel, function bar) keep their
//      layout byte-identical, as do the tablet order screens.
//      Bare routes (login/pin/platform/store) never render the
//      shell column, so they are untouched too.
//   3. Back-office modal forms portal to <body> (outside the
//      shell column), so their overlay divs gain the class
//      directly: inventory (9 dialogs + quick purchase),
//      credit-person dialog, reservations, promotions, cashier
//      expenses tab, item photo suggest, staff attendance,
//      payroll dialogs, staff advances / advance receipt.
//
// Item names are never truncated (no truncation rule added);
// print is untouched (screen media only). Applied ONLY to
// desktop builds; live is never patched.
//
// Usage: node scripts/patch-forms-candela-design.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was
// not found the expected number of times (upstream changed —
// fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app", "app");
const uiFile = join(appDir, "components", "ui.tsx");
const shellFile = join(appDir, "components", "AppShell.tsx");
const cssFile = join(appDir, "globals.css");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const CSS_MARKER = "/* desktop: Candela form density (owner, Dec 3 2026) */";
const CSS = `
${CSS_MARKER}
@media screen {
  .desktop-candela .field-inset {
    min-height: 30px;
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
    padding-left: 0.625rem;
    padding-right: 0.625rem;
    font-size: 13px;
    line-height: 1.3;
  }
  .desktop-candela label {
    font-size: 12px;
  }
  .desktop-candela .btn-primary {
    min-height: 40px;
    font-size: 13px;
  }
  .desktop-candela .panel-sheen {
    padding: 16px;
  }
  .desktop-candela .panel-sheen h2 {
    font-size: 14px;
  }
  .desktop-candela h1 {
    font-size: 18px;
  }
  .desktop-candela table {
    font-size: 12px;
    line-height: 1.4;
  }
  .desktop-candela table th,
  .desktop-candela table td {
    padding: 6px 8px;
  }
  .desktop-candela table td {
    font-size: 12px;
  }
}
`;

// Modal overlay class strings (back-office form dialogs portal to
// <body>, outside the shell column — the overlay itself carries
// the scope class).
const OVERLAY_A =
  "fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4";
const OVERLAY_B =
  "fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4";
const OVERLAY_C =
  "fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-3 sm:p-4";
const OVERLAY_D = "fixed inset-0 z-50 overflow-y-auto bg-black/70 p-4";
const OVERLAY_E =
  "fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4";

// [file, find, replace, expectedCount]
const EDITS = [
  // 1. ui.tsx: btnCls gains the btn-primary hook class.
  [
    uiFile,
    '"rounded-xl bg-grad-primary px-4 py-2.5 font-medium text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100"',
    '"btn-primary rounded-xl bg-grad-primary px-4 py-2.5 font-medium text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100"',
    1,
  ],
  // 2. AppShell: candelaForms route gate beside isTill.
  [
    shellFile,
    'const isTill = pathname === "/till";',
    `const isTill = pathname === "/till";
  // Candela form density (owner, Dec 3 2026): back-office
  // data-entry forms get the compact Candela scale (desktop
  // patch patch-forms-candela-design). The till and the touch
  // order-taking surfaces (waiter/section/KDS/rider/self-orders)
  // and the retail shell keep their own layouts untouched.
  const candelaForms =
    !isTill &&
    !["/waiter", "/my-section", "/kds", "/rider", "/self-orders", "/retail"].some(
      (p) => pathname === p || pathname.startsWith(\`\${p}/\`),
    );`,
    1,
  ],
  // 3. AppShell: content column carries the scope class off-till.
  [
    shellFile,
    '<div className={isTill ? "rise w-full px-4 pb-48 pt-1 lg:px-5" : "rise w-full px-4 pb-36 pt-6 sm:px-6 lg:px-8"}>',
    '<div className={isTill ? "rise w-full px-4 pb-48 pt-1 lg:px-5" : `rise w-full px-4 pb-36 pt-6 sm:px-6 lg:px-8${candelaForms ? " desktop-candela" : ""}`}>',
    1,
  ],
  // 4. Back-office modal overlays gain the scope class.
  [join(appDir, "inventory", "InventoryApp.tsx"), OVERLAY_A, `${OVERLAY_A} desktop-candela`, 9],
  [join(appDir, "inventory", "QuickPurchaseDialog.tsx"), OVERLAY_A, `${OVERLAY_A} desktop-candela`, 1],
  [join(appDir, "attendance", "StaffAttendanceApp.tsx"), OVERLAY_A, `${OVERLAY_A} desktop-candela`, 1],
  [join(appDir, "credit-orders", "AddCreditPersonDialog.tsx"), OVERLAY_B, `${OVERLAY_B} desktop-candela`, 1],
  [join(appDir, "reservations", "ReservationsApp.tsx"), OVERLAY_B, `${OVERLAY_B} desktop-candela`, 3],
  [join(appDir, "promotions", "PromotionsApp.tsx"), OVERLAY_B, `${OVERLAY_B} desktop-candela`, 1],
  [join(appDir, "owner-dashboard", "CashierExpensesTab.tsx"), OVERLAY_B, `${OVERLAY_B} desktop-candela`, 1],
  [join(appDir, "menu", "items", "PhotoSuggest.tsx"), OVERLAY_B, `${OVERLAY_B} desktop-candela`, 1],
  [join(appDir, "payroll", "PayrollApp.tsx"), OVERLAY_C, `${OVERLAY_C} desktop-candela`, 1],
  [join(appDir, "payroll", "PayrollSheetsViews.tsx"), OVERLAY_D, `${OVERLAY_D} desktop-candela`, 1],
  [join(appDir, "cashier-expenses", "AdvanceReceiptOverlay.tsx"), OVERLAY_D, `${OVERLAY_D} desktop-candela`, 1],
  [join(appDir, "cashier-expenses", "StaffAdvancesTab.tsx"), OVERLAY_E, `${OVERLAY_E} desktop-candela`, 1],
];

// Idempotency: the CSS marker + the shell gate together mean the
// patch already ran.
let css;
try {
  css = read(cssFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${cssFile}: ${e.message}`);
  process.exit(1);
}
let shellProbe;
try {
  shellProbe = read(shellFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${shellFile}: ${e.message}`);
  process.exit(1);
}
if (css.includes(CSS_MARKER) && shellProbe.includes("candelaForms")) {
  console.log("Candela form density already present — patch skipped.");
  process.exit(0);
}

// Read every target file once; validate every anchor BEFORE
// writing anything.
const files = new Map();
for (const [file] of EDITS) {
  if (!files.has(file)) {
    try {
      files.set(file, read(file));
    } catch (e) {
      console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
      process.exit(1);
    }
  }
}
for (const [file, find, , expected] of EDITS) {
  const count = files.get(file).split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 80)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  files.set(file, files.get(file).split(find).join(replace));
}

// Post-conditions: scope wired, till branch byte-identical.
const shell = files.get(shellFile);
if (!shell.includes('const candelaForms =') || !shell.includes('" desktop-candela"')) {
  console.error("AppShell: candelaForms gate missing after patch — failing loudly.");
  process.exit(1);
}
if (!shell.includes('"rise w-full px-4 pb-48 pt-1 lg:px-5"')) {
  console.error("AppShell: till content branch changed — failing loudly.");
  process.exit(1);
}
if (!files.get(uiFile).includes('"btn-primary rounded-xl bg-grad-primary')) {
  console.error("ui.tsx: btn-primary hook missing after patch — failing loudly.");
  process.exit(1);
}
for (const [file, content] of files) {
  writeFileSync(file, content);
}

// CSS (append once).
if (!css.includes(CSS_MARKER)) {
  writeFileSync(cssFile, css.replace(/\s*$/, "\n") + CSS);
}
console.log(
  "Candela form density applied (30px fields, 12px labels, compact panels/tables; till + touch surfaces untouched).",
);
