// Desktop-only in-account Connect button (owner, Nov 29
// 2026 via WhatsApp): AFTER LOGIN there must be a CONNECT
// button in the account — he asked for the demand/section
// account; applied to the tablet-facing screens (section +
// waiter). Besides the pre-login QR scan and the no-signal
// popup's Connect button, a logged-in user can (re)connect
// to the till from inside the account. Behaviour: if the
// tablet bridge exists (window.KkrTablet.connect — the
// Android app opens its QR scanner; scanning the till's QR
// saves the till and loads the POS from it, staying logged
// in and permanently connected), call it; otherwise reload
// the page (reconnects to the till server + realtime). Compact, 5px
// radius, line3 border; till Classic untouched. Desktop
// builds only — live is never patched.
//
// Usage: node scripts/patch-connect-button.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const sectionFile = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
const waiterFile = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// The shared click behaviour, inlined at each button: the
// Android tablet app exposes window.KkrTablet.connect()
// (opens the QR scanner -> scan the till's QR -> connected,
// permanently); anywhere else a plain reload reconnects to
// the till + realtime.
const CONNECT_ONCLICK = `() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void } }).KkrTablet;
              if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }`;

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- MySectionApp: Connect button beside the section title.
  // The POS header already ships the wrapping flex row with a
  // full-width-at-phone title block (basis-full, Dec 4 2026
  // owner photo fix) — this patch only adds the button into
  // the row; at phone widths it wraps below the title.
  [
    sectionFile,
    `      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-full min-[641px]:basis-0">
          <h1 className="text-2xl font-bold text-ink">
            <SectionName section={data.section} dotClassName="h-3.5 w-3.5" /> — My Section
          </h1>
          <p className="mt-1 text-sm text-muted">
            Your section&apos;s stock, what it has used, and its demands.
          </p>
        </div>
      </div>`,
    `      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-full min-[641px]:basis-0">
          <h1 className="text-2xl font-bold text-ink">
            <SectionName section={data.section} dotClassName="h-3.5 w-3.5" /> — My Section
          </h1>
          <p className="mt-1 text-sm text-muted">
            Your section&apos;s stock, what it has used, and its demands.
          </p>
        </div>
        {/* Connect (owner, Nov 29 2026): scan-and-connect to
            the till from inside the account — the tablet
            bridge opens the QR scanner; elsewhere a reload
            reconnects. */}
        <button
          type="button"
          data-desktop-connect="1"
          title="Reconnect to the till"
          aria-label="Connect to till"
          onClick={${CONNECT_ONCLICK}}
          className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
        >
          Connect
        </button>
      </div>`,
    1,
  ],
  // ---- WaiterApp: Connect button in the app bar, after the
  //      live-connection pill.
  [
    waiterFile,
    `          {/* AsanHub Local pill (Nov 19 2026): the till link is a`,
    `          {/* Connect (owner, Nov 29 2026): scan-and-connect
              to the till from inside the account — the tablet
              bridge opens the QR scanner; elsewhere a reload
              reconnects. */}
          <button
            type="button"
            data-desktop-connect="1"
            title="Reconnect to the till"
            aria-label="Connect to till"
            onClick={${CONNECT_ONCLICK}}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
          >
            Connect
          </button>
          {/* AsanHub Local pill (Nov 19 2026): the till link is a`,
    1,
  ],
];

let section;
try {
  section = read(sectionFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${sectionFile}: ${e.message}`);
  process.exit(1);
}

if (section.includes("data-desktop-connect")) {
  console.log("Connect button already present — patch skipped.");
  process.exit(0);
}

const byFile = new Map();
for (const [file, find, , expected] of EDITS) {
  if (!byFile.has(file)) byFile.set(file, read(file));
  const src = byFile.get(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  byFile.set(file, byFile.get(file).split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);
console.log(
  "Connect button applied (MySectionApp + WaiterApp headers; KkrTablet bridge or reload).",
);
