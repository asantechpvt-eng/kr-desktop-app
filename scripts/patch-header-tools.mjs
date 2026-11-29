// Desktop-only HEADER TOOLS (owner, Nov 29 2026 ~19:32 PKT,
// photo): the separate cashier tools bar above the counter
// (Tablet QR / License / Sync) eats space. Owner's exact
// instructions:
//   1. NO separate bar — the three live IN the existing header.
//   2. Tablet QR = QR icon only, NO text.
//   3. License = smaller text, only the necessary text (days).
//   4. Sync = small font too.
//   5. All three small font, fitted in the header.
//   6. Review existing header buttons; remove only what is
//      not needed (done in the report — none removed: Refresh
//      was owner-ordered Nov 29, Connected/Session pills are
//      status, account/logout/notifications are functional;
//      ThemeToggle flagged as the only removable candidate).
//
// Implementation: DesktopCashierTools moves from above the
// Desi counter into the AppShell top bar (till screen only,
// same Tauri gate, same role gate for sync), rendered
// compact. The QR trigger becomes icon-only; license shows
// days only; sync keeps its status word at 11px. The big-QR
// dialog (with the connected-devices list) and both modals
// are unchanged.
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-header-tools.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";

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

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function applyEdits(label, src, edits) {
  for (const [name, anchor] of edits.map((e) => [e[0], e[1]])) {
    if (count(src, anchor) !== 1) {
      fail(`${label}: ${name} anchor not found exactly once — upstream changed; failing loudly.`);
    }
  }
  let out = src;
  for (const [, anchor, replacement] of edits) {
    out = out.replace(anchor, replacement);
  }
  return out;
}

const MARKER = "data-desktop-header-tools";

// ===========================================================================
// 1. TillApp — remove the separate bar above the counter.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read TillApp.tsx (${file})`);
  if (!src.includes("DesktopCashierTools")) {
    console.log("TillApp already patched — skipped.");
  } else {
    src = applyEdits("TillApp", src, [
      [
        "tools import",
        `import DesktopCashierTools from "./DesktopCashierTools";\n`,
        ``,
      ],
      [
        "tools bar render",
        `        {/* Desktop (owner, Nov 29 2026): cashier-screen tools —
            tablet-connect QR + license key + sync settings —
            above the Desi counter. Classic hides the AppShell
            sidebar (where these live for other screens), so the
            cashier reaches all three from here. Desktop shell
            only — renders nothing in a browser. */}
        <DesktopCashierTools role={myRole} />
`,
        ``,
      ],
    ]);
    if (src.includes("DesktopCashierTools")) {
      fail("TillApp: DesktopCashierTools still present — failing loudly.");
    }
    writeFileSync(file, src);
    console.log("TillApp: separate tools bar removed.");
  }
}

// ===========================================================================
// 2. AppShell — render the tools compactly in the top bar (till only).
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read AppShell.tsx (${file})`);
  if (src.includes(MARKER)) {
    console.log("AppShell already patched — skipped.");
  } else {
    src = applyEdits("AppShell", src, [
      [
        "tools import",
        `import { navAllowedForRole } from "@/lib/staff-roles";`,
        `import { navAllowedForRole } from "@/lib/staff-roles";
import DesktopCashierTools from "../till/DesktopCashierTools";`,
      ],
      [
        "tools in header",
        `                  {/* Desktop (owner, Nov 29 2026): the header
                      Refresh button reloads the screen — a
                      stuck-screen safety net. (Live web keeps
                      handleRefresh's drain-and-report here.) */}`,
        `                  {/* Desktop (owner, Nov 29 2026): the cashier
                      tools — tablet QR (icon only), license days,
                      sync status — live IN this header, compact.
                      No separate bar above the counter any more.
                      Desktop shell only; renders nothing in a
                      browser. */}
                  {isTill && (
                    <span ${MARKER}="1" className="flex items-center">
                      <DesktopCashierTools role={me?.role ?? ""} />
                    </span>
                  )}
                  {/* Desktop (owner, Nov 29 2026): the header
                      Refresh button reloads the screen — a
                      stuck-screen safety net. (Live web keeps
                      handleRefresh's drain-and-report here.) */}`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("AppShell: cashier tools in the header.");
  }
}

// ===========================================================================
// 3. DesktopCashierTools — compact header rendering.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "DesktopCashierTools.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read DesktopCashierTools.tsx (${file})`);
  if (src.includes("compact header tools")) {
    console.log("DesktopCashierTools already patched — skipped.");
  } else {
    src = applyEdits("DesktopCashierTools", src, [
      [
        "header comment",
        `// Desktop app only (KKR Desktop POS shell): cashier-screen tools
// (owner, Nov 29 2026) — tablet-connect QR + license key + server
// sync settings in one slim row above the Desi counter. Classic
// hides the AppShell sidebar (where the QR card / license line /
// sync entry live for other screens), so the cashier reaches all
// three from here. Renders nothing in a normal browser —
// window.__TAURI__ exists only inside the desktop app, so the live
// web POS is unaffected. Injected at build time by
// scripts/patch-remove-local-hub.mjs (kr-desktop-app repo).`,
        `// Desktop app only (KKR Desktop POS shell): cashier tools
// (owner, Nov 29 2026) — tablet-connect QR + license key +
// server sync, as compact header tools inside the AppShell
// top bar (no separate bar above the counter). Renders
// nothing in a normal browser — window.__TAURI__ exists only
// inside the desktop app, so the live web POS is unaffected.
// Injected at build time by scripts/patch-remove-local-hub.mjs
// + scripts/patch-header-tools.mjs (kr-desktop-app repo).`,
      ],
      [
        "compact button class",
        `const toolBtnCls =
  "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-1 text-sm font-semibold text-ink2 shadow-sm transition hover:bg-raised";`,
        `// Desktop (owner, Nov 29 2026): compact header tools —
// small font, fitted into the top bar beside the other
// header pills.
const toolBtnCls =
  "inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full border border-line bg-panel px-2 py-0.5 text-[11px] font-semibold text-ink2 shadow-sm transition hover:bg-raised";`,
      ],
      [
        "license trial label",
        `          setLabel("License: " + info.trial_days_left + " days left (trial)");`,
        `          setLabel(info.trial_days_left + "d (trial)");`,
      ],
      [
        "license active label",
        `          setLabel("License: " + days + " days left");
        } else {`,
        `          setLabel(days + "d left");
        } else {`,
      ],
      [
        "license activate label",
        `      setLabel("License: " + days + " days left");
      setMsg("Key lag gayi hai — " + days + " din mil gaye.");`,
        `      setLabel(days + "d left");
      setMsg("Key lag gayi hai — " + days + " din mil gaye.");`,
      ],
      [
        "sync status size",
        `        <span className={"text-xs font-bold " + st.cls}>{st.text}</span>`,
        `        <span className={"text-[11px] font-bold " + st.cls}>{st.text}</span>`,
      ],
      [
        "no separate bar",
        `  return (
    <div
      data-desktop-cashier-tools="1"
      className="mx-4 mb-2 flex flex-wrap items-center gap-2"
    >
      <DesktopTillQr />
      <DesktopLicenseButton />
      {syncAllowed && <DesktopSyncButton />}
    </div>
  );`,
        `  return (
    <span
      data-desktop-cashier-tools="1"
      className="flex items-center gap-1.5"
    >
      <DesktopTillQr />
      <DesktopLicenseButton />
      {syncAllowed && <DesktopSyncButton />}
    </span>
  );`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("DesktopCashierTools: compact header rendering.");
  }
}

// ===========================================================================
// 4. DesktopTillQr — icon-only trigger (no text).
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "DesktopTillQr.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read DesktopTillQr.tsx (${file})`);
  if (!src.includes("Tablet QR</span>")) {
    console.log("DesktopTillQr already patched — skipped.");
  } else {
    src = applyEdits("DesktopTillQr", src, [
      [
        "icon-only trigger",
        `        className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-line bg-panel px-2 py-1 shadow-sm transition hover:bg-raised"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt="Till connect QR" className="h-9 w-9 rounded bg-white p-0.5" />
        <span className="text-xs font-semibold text-ink2">Tablet QR</span>
      </button>`,
        `        className="inline-flex min-h-8 shrink-0 items-center rounded-full border border-line bg-panel px-1.5 py-0.5 shadow-sm transition hover:bg-raised"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt="Till connect QR" className="h-6 w-6 rounded bg-white p-0.5" />
      </button>`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("DesktopTillQr: icon-only trigger.");
  }
}

console.log("Header-tools patch done.");
