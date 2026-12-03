// Desktop-only mobile header fix + local-connection wording
// (owner, Nov 29 2026, from his phone screenshot of the waiter
// screen):
//
// 1. MOBILE LAYOUT: the restaurant name stacked one letter per
//    line and the amber "Till se connect" button was cut off
//    at the right edge. Root cause: the row-1 Connect button
//    (patch_connect) is shrink-0 and NOT hidden on narrow
//    screens, so Home + Connect + Log out crush the identity
//    block below the longest-word width and `break-words`
//    breaks "Restaurant" letter by letter; the phone row's
//    shrink-0 buttons overflow the row with no wrap. Fix: the
//    name is one line (truncate + ellipsis), the identity
//    sub-line truncates, the row-1 Connect hides at <=640px
//    and a Connect copy joins the phone row, and the phone
//    row wraps instead of overflowing. MySectionApp's title
//    already word-wraps; it only steps down a size on phones.
//    Desktop widths are unchanged.
//
// 2. CHIPS REMOVED (owner, Nov 29): the web-POS "Live" pill
//    and the AsanHub local-pairing pill ("Local · Pair
//    karein") have NO place in the offline build — both are
//    removed everywhere (waiter both rows, KDS incl. its hub
//    chip, Orders, Delivery, Rider, My Salary; the till's
//    Local-hub pill is replaced by the tablet-connect QR).
//    The in-account Connect button stays and keeps working.
//    Where a connection status still shows (till + AppShell
//    pills), it reads Connected/Disconnected — the local
//    till-PC connection, nothing else.
//
// 3. CONNECTION WORDING: every user-visible offline/online/
//    server banner sentence is reworded to the local till
//    connection. Internal state names (status === "live",
//    kind "offline", browser online/offline events),
//    order-source labels ("Online" orders), the "Online
//    store" tab/nav labels, the AI-availability note and the
//    owner-ordered Server Sync card (target Live/Staging +
//    its Connected status) are NOT connection state and stay
//    untouched. Desktop builds only — live is never patched.
//
// Usage: node scripts/patch-mobile-header.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const waiterFile = join(appDir, "app", "waiter", "WaiterApp.tsx");
const sectionFile = join(appDir, "app", "my-section", "MySectionApp.tsx");
const tillFile = join(appDir, "app", "till", "TillApp.tsx");
const tillQrFile = join(appDir, "app", "till", "DesktopTillQr.tsx");
const shellFile = join(appDir, "app", "components", "AppShell.tsx");
const bannerFile = join(appDir, "app", "components", "LastSyncedBanner.tsx");
const khataFile = join(appDir, "app", "customers", "KhataPanel.tsx");
const demandsFile = join(appDir, "app", "demands", "DemandsApp.tsx");
const kdsFile = join(appDir, "app", "kds", "KdsApp.tsx");
const ordersFile = join(appDir, "app", "orders", "OrdersApp.tsx");
const deliveryFile = join(appDir, "app", "delivery", "DeliveryBoardApp.tsx");
const riderFile = join(appDir, "app", "rider", "RiderApp.tsx");
const salaryFile = join(appDir, "app", "my-salary", "MySalaryApp.tsx");
const realtimeFile = join(appDir, "lib", "useRealtime.ts");
const offlineNavFile = join(appDir, "lib", "offline-nav.ts");
const custNoticeFile = join(appDir, "lib", "customer-search-notice.ts");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// The shared Connect click behaviour (same as patch_connect):
// the Android tablet app exposes window.KkrTablet.connect()
// (opens the QR scanner -> scan the till's QR -> connected,
// permanently); anywhere else a plain reload reconnects to
// the till + realtime.
const CONNECT_ONCLICK = `() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void } }).KkrTablet;
              if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }`;

// Compact tablet-connect QR for the cashier screen (owner,
// Nov 29: the QR lives where the Local-hub pill was — the
// cashier shows it, the tablet taps Connect and scans).
// Same address source as the Settings card (get_till_address
// -> "http://<lan-ip>:3000"); tap the small QR for a big one.
const TILL_QR = `"use client";

// Desktop app only (KKR Desktop POS shell): tablet-connect QR
// on the cashier screen (owner, Nov 29 2026) — replaces the
// old Local-hub pill in the till header. Shows this till PC's
// LAN address as a QR code; the tablet/mobile taps Connect
// and scans it to connect permanently. Tap the small QR for
// a big one. Renders nothing in a normal browser —
// window.__TAURI__ exists only inside the desktop app, so the
// live web POS is unaffected. Injected at build time by
// scripts/patch-mobile-header.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";
import QRCode from "qrcode";

export default function DesktopTillQr() {
  const [address, setAddress] = useState("");
  const [qr, setQr] = useState("");
  const [big, setBig] = useState(false);

  useEffect(() => {
    let alive = true;
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    t.core
      .invoke("get_till_address")
      .then(async (addr: string) => {
        if (!alive || !addr) return;
        setAddress(addr);
        const url = await QRCode.toDataURL(addr, { width: 260, margin: 2 });
        if (alive) setQr(url);
      })
      .catch(() => {
        // Not in the desktop shell (or no LAN yet) — render nothing.
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!address || !qr) return null;

  return (
    <>
      <button
        type="button"
        data-desktop-till-qr="1"
        title="Tablet Connect QR — tablet se scan karein"
        aria-label="Tablet Connect QR"
        onClick={() => setBig(true)}
        className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-line bg-panel px-2 py-1 shadow-sm transition hover:bg-raised"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt="Till connect QR" className="h-9 w-9 rounded bg-white p-0.5" />
        <span className="text-xs font-semibold text-ink2">Tablet QR</span>
      </button>
      {big && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setBig(false)}
          role="dialog"
          aria-label="Tablet Connect QR"
        >
          <div className="rounded-2xl bg-panel p-5 text-center shadow-xl">
            <h2 className="mb-1 text-base font-bold text-ink">Tablet Connect (QR)</h2>
            <p className="mb-3 text-sm text-muted">
              Tablet app mein Connect dabayein aur ye QR scan karein —
              tablet khud connect ho jayegi.
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr}
              alt="Till connect QR"
              className="mx-auto h-[260px] w-[260px] rounded-lg bg-white p-2"
            />
            <p className="mt-3 text-sm font-semibold text-ink">{address}</p>
            <p className="mt-1 text-xs text-muted">Band karne ke liye kahin bhi tap karein</p>
          </div>
        </div>
      )}
    </>
  );
}
`;

// [file, find, replace, expectedCount] — applied sequentially,
// each count verified against the CURRENT state of the file.
const EDITS = [
  // ================= WaiterApp: mobile header =================
  // Name: one line + ellipsis, never letter-by-letter.
  [
    waiterFile,
    `<h1 className="break-words text-[17px] font-bold leading-tight tracking-tight text-ink min-[1101px]:text-[26px]">`,
    `<h1 className="truncate text-[17px] font-bold leading-tight tracking-tight text-ink min-[1101px]:text-[26px]">`,
    1,
  ],
  // Identity sub-line (waiter · role · branch): one line too.
  [
    waiterFile,
    `<p className="text-xs leading-tight text-muted">`,
    `<p className="truncate text-xs leading-tight text-muted">`,
    1,
  ],
  // Row-1 Connect button (added by patch_connect): hide on
  // phones — the phone row carries its own copy below.
  [
    waiterFile,
    `className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"`,
    `className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised max-[640px]:hidden"`,
    1,
  ],
  // Row-1 "Live" pill: removed (owner, Nov 29 — no Live chip
  // in the offline build).
  [
    waiterFile,
    `          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs font-semibold text-ink2 ring-1 ring-inset ring-white/10 max-[640px]:hidden">
            <span className={\`h-2 w-2 rounded-full \${live ? "bg-emerald-400" : "bg-amber-400"}\`} />
            {realtimePillLabel(realtimeStatus, false)}
          </span>
`,
    ``,
    1,
  ],
  // Row-1 AsanHub Local pill: removed (owner, Nov 29 — no
  // local-pairing chip in the offline build).
  [
    waiterFile,
    `          {/* AsanHub Local pill (Nov 19 2026): the till link is a
              SEPARATE fact from the server link — never merged into
              the Live pill. Three states (Nov 20 2026): unpaired →
              "Pair karein" opening the pair dialog; paired but the
              till does not answer → "Till nahi mil raha"; paired
              and answering → "Till se jura". */}
          {renderHubPill(true)}
`,
    ``,
    1,
  ],
  // Phone row: wrap instead of overflowing off the right edge.
  [
    waiterFile,
    `<div className="mt-2 flex items-center gap-2.5 min-[641px]:hidden">`,
    `<div className="mt-2 flex flex-wrap items-center gap-2.5 min-[641px]:hidden">`,
    1,
  ],
  // Phone-row "Live" pill: removed.
  [
    waiterFile,
    `          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs font-semibold text-ink2 ring-1 ring-inset ring-white/10">
            <span className={\`h-2 w-2 rounded-full \${live ? "bg-emerald-400" : "bg-amber-400"}\`} />
            {realtimePillLabel(realtimeStatus, false)}
          </span>
`,
    ``,
    1,
  ],
  // Phone row: the hub pill call becomes the Connect copy
  // (same bridge/reload behaviour), so Connect stays visible
  // and reachable on phones.
  [
    waiterFile,
    `          {renderHubPill(false)}
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    `          {/* Connect (phone row): same scan-and-connect as the
              row-1 copy above, which hides at <=640px so the
              restaurant name keeps its width. */}
          <button
            type="button"
            data-desktop-connect="phone"
            title="Reconnect to the till"
            aria-label="Connect to till"
            onClick={${CONNECT_ONCLICK}}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
          >
            Connect
          </button>
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    1,
  ],
  // The hub-pill renderer itself goes too (its "Local · Pair
  // karein" copy must leave the bundle with the chip).
  [
    waiterFile,
    `  // The Local pill's three states (Nov 20 2026 — the pill must
  // never read as "orders flow" when they cannot): no pairing on
  // this tablet → amber "Pair karein" opening the pair dialog;
  // paired but the till does not answer → amber "Till nahi mil
  // raha"; paired and answering → green "Till se jura". One
  // renderer for both header rows so they can never drift.
  // W5-10 (audit 5, Nov 25 2026): "answering" means the 30 s
  // HTTP probe — the send path. A dropped WS alone never flips
  // the pill amber while orders still flow (see hubPillState).
  // \`hideOnNarrow\` hides the desktop copy below 640px (the phone
  // row renders its own copy there).
  const renderHubPill = (hideOnNarrow: boolean) => {
    const state = hubPillState(hubPairing !== null, hubReachable, hubWsOpen);
    const base =
      "inline-flex shrink-0 items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs font-semibold text-ink2 ring-1 ring-inset ring-white/10" +
      (hideOnNarrow ? " max-[640px]:hidden" : "");
    if (state === "unpaired") {
      return (
        <button
          type="button"
          onClick={() => setHubPairOpen(true)}
          className={\`\${base} cursor-pointer transition hover:bg-raised\`}
          title="Till se connect karein — QR scan ya IP + code"
        >
          <span className="h-2 w-2 rounded-full bg-amber-400" />
          Local · Pair karein
        </button>
      );
    }
    return (
      <span className={base}>
        <span className={\`h-2 w-2 rounded-full \${state === "connected" ? "bg-emerald-400" : "bg-amber-400"}\`} />
        {state === "connected" ? "Local · Till se jura" : "Local · Till nahi mil raha"}
      </span>
    );
  };
`,
    ``,
    1,
  ],
  // The pill-label import has no other use in this file.
  [
    waiterFile,
    `import { realtimePillLabel } from "@/lib/useRealtime";
`,
    ``,
    1,
  ],
  // ================= MySectionApp: phone title size =================
  [
    sectionFile,
    `          <h1 className="text-2xl font-bold text-ink">
            <SectionName section={data.section} dotClassName="h-3.5 w-3.5" /> — My Section
          </h1>`,
    `          <h1 className="text-2xl font-bold text-ink max-[640px]:text-xl">
            <SectionName section={data.section} dotClassName="h-3.5 w-3.5" /> — My Section
          </h1>`,
    1,
  ],
  [
    sectionFile,
    `<h1 className="text-2xl font-bold text-ink">My Section</h1>`,
    `<h1 className="text-2xl font-bold text-ink max-[640px]:text-xl">My Section</h1>`,
    2,
  ],
  // ================= KDS: both chips removed =================
  [
    kdsFile,
    `        {paperMode ? (
          <span className="rounded-full bg-line2 px-2 py-0.5 text-xs font-semibold text-muted ring-1 ring-inset ring-white/10">
            🖨 Paper mode
          </span>
        ) : (
          <span className={\`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset \${realtimeStatus === "live" ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/20" : "bg-line2 text-muted ring-white/10"}\`}>
            {realtimePillLabel(realtimeStatus)}
          </span>
        )}`,
    `        {paperMode && (
          <span className="rounded-full bg-line2 px-2 py-0.5 text-xs font-semibold text-muted ring-1 ring-inset ring-white/10">
            🖨 Paper mode
          </span>
        )}`,
    1,
  ],
  [
    kdsFile,
    `        {/* Hub link (audit 4 K-N3): hub orders land on this board
            only while the hub WS is up. Shown only once an endpoint
            was found (pairing or the till PC's own hub) — a board
            with no hub at all is today's behaviour, and the pill
            would be noise there. */}
        {hubAttempted && (
          <span className={\`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset \${hubConnected ? "bg-violet-500/12 text-violet-200 ring-violet-400/20" : "bg-amber-500/12 text-amber-300 ring-amber-400/25"}\`}>
            {hubConnected ? "Hub · connected" : "Hub · reconnecting…"}
          </span>
        )}
`,
    ``,
    1,
  ],
  [
    kdsFile,
    `import { realtimePillLabel, useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    `import { useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    1,
  ],
  // ================= Orders: Live pill removed =================
  [
    ordersFile,
    `        <span className={\`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset \${realtimeStatus === "live" ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/20" : "bg-line2 text-muted ring-white/10"}\`}>
          {realtimePillLabel(realtimeStatus)}
        </span>
`,
    ``,
    1,
  ],
  [
    ordersFile,
    `import { realtimePillLabel, useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    `import { useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    1,
  ],
  // ================= Delivery: Live pill removed =================
  [
    deliveryFile,
    `        <span className={\`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset \${realtimeStatus === "live" ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/20" : "bg-line2 text-muted ring-white/10"}\`}>
          {realtimePillLabel(realtimeStatus)}
        </span>
`,
    ``,
    1,
  ],
  [
    deliveryFile,
    `import { realtimePillLabel, useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    `import { useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    1,
  ],
  // ================= Rider: Live pill removed =================
  [
    riderFile,
    `          {/* Audit 3 K7: the rider had no Live/Offline signal at
              all — the same pill KDS shows, same status source. */}
          <span className={\`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset \${realtimeStatus === "live" ? "bg-emerald-500/12 text-emerald-300 ring-emerald-400/20" : "bg-line2 text-muted ring-white/10"}\`}>
            {realtimePillLabel(realtimeStatus)}
          </span>
`,
    ``,
    1,
  ],
  [
    riderFile,
    `import { realtimePillLabel, useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    `import { useTenantId, useTenantSocket } from "@/lib/useRealtime";`,
    1,
  ],
  // ================= My Salary: Live pill removed =================
  [
    salaryFile,
    `        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs font-semibold text-ink2 ring-1 ring-inset ring-white/10">
          <span className={\`h-2 w-2 rounded-full \${live ? "bg-emerald-400" : "bg-amber-400"}\`} />
          {realtimePillLabel(realtimeStatus, false)}
        </span>
`,
    ``,
    1,
  ],
  [
    salaryFile,
    `import { realtimePillLabel } from "@/lib/useRealtime";
`,
    ``,
    1,
  ],
  // ================= Connection pill label (lib) =================
  // Kept correct for any remaining/future use: the local till
  // link reads Connected, never Live.
  [
    realtimeFile,
    `if (status === "live") return dotted ? "● Live" : "Live";`,
    `if (status === "live") return dotted ? "● Connected" : "Connected";`,
    1,
  ],
  // ================= TillApp: status pill + QR spot =================
  [
    tillFile,
    `          <span className="rounded-lg bg-emerald-500/10 px-3 py-1 text-sm font-medium text-emerald-300">
            ● Online
          </span>`,
    `          <span className="rounded-lg bg-emerald-500/10 px-3 py-1 text-sm font-medium text-emerald-300">
            ● Connected
          </span>`,
    1,
  ],
  [
    tillFile,
    `● Offline — selling from the saved menu`,
    `● Disconnected — selling from the saved menu`,
    1,
  ],
  // The Local-hub pill leaves; the tablet-connect QR takes
  // its spot on the cashier screen (owner, Nov 29).
  [
    tillFile,
    `        {/* AsanHub (Nov 19 2026): the Local pill is a SEPARATE fact
            from Online — the LAN hub can be up while the net is down
            and vice versa. Audit 4 T-G8 (Nov 25 2026): it ALSO
            renders when the probe has FAILED (hub absent/down) —
            before this fix a failed probe left no pill at all, so
            the till could read server-Live while waiter orders
            could not arrive offline. Still hidden before the
            first probe has run (nothing known yet). */}
        {(() => {
          const pill = tillHubPillState(
            hubInfo !== null,
            hubProbeFailed,
            hubConnected,
          );
          if (pill === "hidden") return null;
          return (
            <span
              className={
                pill === "connected"
                  ? "rounded-lg bg-sky-500/10 px-3 py-1 text-sm font-medium text-sky-300"
                  : "rounded-lg bg-amber-500/10 px-3 py-1 text-sm font-medium text-amber-300"
              }
              title="Local hub (AsanHub): waiter tablets on this Wi-Fi reach this till without the internet"
            >
              {pill === "connected"
                ? "● Local · Till se jura"
                : "○ Local · Hub nahi mil raha"}
            </span>
          );
        })()}
`,
    `        {/* Tablet-connect QR (owner, Nov 29 2026): where the
            Local-hub pill sat. The cashier shows it; the tablet
            taps Connect and scans to connect permanently.
            Desktop shell only — renders nothing in a browser. */}
        <DesktopTillQr />
`,
    1,
  ],
  [
    tillFile,
    `import { StaleSessionBanner } from "./StaleSessionBanner";`,
    `import { StaleSessionBanner } from "./StaleSessionBanner";
import DesktopTillQr from "./DesktopTillQr";`,
    1,
  ],
  // ================= AppShell pill =================
  [
    shellFile,
    `{offline ? "● Offline" : "● Online"}`,
    `{offline ? "● Disconnected" : "● Connected"}`,
    1,
  ],
  // ================= AppShell banners / notices =================
  [
    shellFile,
    `                    Can&rsquo;t reach the server — the POS keeps
                    working. Sales are queued on this device and will
                    sync automatically when the connection returns.`,
    `                    Can&rsquo;t reach the till — the POS keeps
                    working. Sales are queued on this device and will
                    sync automatically when the till connection returns.`,
    1,
  ],
  [
    shellFile,
    `                    You&rsquo;re offline — the POS keeps working. Sales
                    are queued on this device and will sync
                    automatically when the internet returns.`,
    `                    Disconnected from the till — the POS keeps working. Sales
                    are queued on this device and will sync
                    automatically when the till connection returns.`,
    1,
  ],
  [
    shellFile,
    `"You are offline — showing the last loaded record. The shift end will queue and sync when the connection returns."`,
    `"Disconnected from the till — showing the last loaded record. The shift end will queue and sync when the till connection returns."`,
    1,
  ],
  [
    shellFile,
    `"The record is unavailable offline — the shift end will be recorded when you're back online."`,
    `"The record is unavailable while disconnected — the shift end will be recorded when the till connection returns."`,
    1,
  ],
  [
    shellFile,
    `"Could not check the shift — you may be offline. Try again when you are online."`,
    `"Could not check the shift — the till connection may be down. Try again when it returns."`,
    1,
  ],
  [
    shellFile,
    `            You&apos;re offline — the sign-in page needs a connection. It will
            open automatically when you&apos;re back online.`,
    `            Disconnected from the till — the sign-in page needs the till connection. It will
            open automatically when it returns.`,
    1,
  ],
  [
    shellFile,
    `                  You&apos;re offline — you won&apos;t be able to sign
                  back in until you&apos;re back online. Stay signed in
                  if you still need the till.`,
    `                  Disconnected from the till — you won&apos;t be able to sign
                  back in until the till connection returns. Stay signed in
                  if you still need the till.`,
    1,
  ],
  [
    shellFile,
    `aria-label="You're offline"`,
    `aria-label="Disconnected from the till"`,
    1,
  ],
  [
    shellFile,
    `                <h3 className="text-lg font-semibold tracking-tight text-ink">
                  You&rsquo;re offline
                </h3>`,
    `                <h3 className="text-lg font-semibold tracking-tight text-ink">
                  Disconnected from the till
                </h3>`,
    1,
  ],
  [
    shellFile,
    `"You're still on the till — it keeps working offline, and your sales stay saved on this device."`,
    `"You're still on the till — it keeps working without a connection, and your sales stay saved on this device."`,
    1,
  ],
  [
    shellFile,
    `"Your current screen is still here — nothing was lost. The till keeps working offline."`,
    `"Your current screen is still here — nothing was lost. The till keeps working without a connection."`,
    1,
  ],
  [
    shellFile,
    `Still offline — try again when the internet returns.`,
    `Still disconnected — try again when the till connection returns.`,
    1,
  ],
  [
    shellFile,
    "`You're offline — showing data last synced ${formatOverlaySyncedAt(overlaySyncedAt)}. It will refresh when the internet returns.`",
    "`Disconnected from the till — showing data last synced ${formatOverlaySyncedAt(overlaySyncedAt)}. It will refresh when the till connection returns.`",
    1,
  ],
  [
    shellFile,
    `"You're offline — this screen has no synced data on this device yet."`,
    `"Disconnected from the till — this screen has no synced data on this device yet."`,
    1,
  ],
  // ================= LastSyncedBanner =================
  [
    bannerFile,
    `        You&apos;re offline — showing {stale.label} last synced{" "}
        {formatSyncedAt(stale.syncedAt)}. It will refresh when the internet returns.`,
    `        Disconnected from the till — showing {stale.label} last synced{" "}
        {formatSyncedAt(stale.syncedAt)}. It will refresh when the till connection returns.`,
    1,
  ],
  // ================= KhataPanel =================
  [
    khataFile,
    `"Could not identify you offline — reconnect and try again. The entry was not queued."`,
    `"Could not identify you while disconnected — reconnect to the till and try again. The entry was not queued."`,
    1,
  ],
  [
    khataFile,
    "`Wasooli of ${formatPaisa(amountPaisa)} queued offline — it will land on the customer ledger when you're back online.`",
    "`Wasooli of ${formatPaisa(amountPaisa)} queued while disconnected — it will land on the customer ledger when the till connection returns.`",
    1,
  ],
  [
    khataFile,
    "`Due of ${formatPaisa(amountPaisa)} queued offline — it will land on the customer ledger when you're back online.`",
    "`Due of ${formatPaisa(amountPaisa)} queued while disconnected — it will land on the customer ledger when the till connection returns.`",
    1,
  ],
  // ================= DemandsApp =================
  [
    demandsFile,
    `"You're offline — showing the last saved list. The message below is ready; copy it now, or send it on WhatsApp once you're back online."`,
    `"Disconnected from the till — showing the last saved list. The message below is ready; copy it now, or send it on WhatsApp once the till connection returns."`,
    1,
  ],
  [
    demandsFile,
    `"You're offline — this list was loaded earlier. The message below is ready; copy it now, or send it on WhatsApp once you're back online."`,
    `"Disconnected from the till — this list was loaded earlier. The message below is ready; copy it now, or send it on WhatsApp once the till connection returns."`,
    1,
  ],
  // ================= KdsApp banners =================
  [
    kdsFile,
    `"The board cannot reach the server right now — orders rung on this device are listed below, and the board refreshes itself when the connection returns."`,
    `"The board cannot reach the till right now — orders rung on this device are listed below, and the board refreshes itself when the till connection returns."`,
    1,
  ],
  [
    kdsFile,
    `"You are offline. The board cannot load new tickets right now — orders rung on this device are listed below, and the board refreshes itself when the connection returns."`,
    `"Disconnected from the till. The board cannot load new tickets right now — orders rung on this device are listed below, and the board refreshes itself when the till connection returns."`,
    1,
  ],
  [
    kdsFile,
    `              You are offline. This page shows the last slips it loaded,
              plus the orders queued on this device — new orders from
              other devices will appear when the connection returns.`,
    `              Disconnected from the till. This page shows the last slips it loaded,
              plus the orders queued on this device — new orders from
              other devices will appear when the till connection returns.`,
    1,
  ],
  // ================= lib/offline-nav.ts (dialog explanations) =================
  [
    offlineNavFile,
    `"The AI Assistant answers on the server — Asan thinks there, not on this device, so there is no answer to show offline."`,
    `"The AI Assistant answers on the till — Asan thinks there, not on this device, so there is no answer to show while disconnected."`,
    1,
  ],
  [
    offlineNavFile,
    `"The AsanAI KKR agent answers on the server — it reads live sales, stock and payroll figures there, not on this device, so there is no answer to show offline."`,
    `"The AsanAI KKR agent answers on the till — it reads current sales, stock and payroll figures there, not on this device, so there is no answer to show while disconnected."`,
    1,
  ],
  [
    offlineNavFile,
    `"Loyalty points and coupons are decided by server rules, so they can't be checked or applied offline."`,
    `"Loyalty points and coupons are decided by till rules, so they can't be checked or applied while disconnected."`,
    1,
  ],
  [
    offlineNavFile,
    `"Receiving against a purchase order needs the server's copy of it — a queued order has no server id yet, so receiving stays online-only."`,
    `"Receiving against a purchase order needs the till's copy of it — a queued order has no till id yet, so receiving stays connected-only."`,
    1,
  ],
  [
    offlineNavFile,
    `"Some settings actions run on the server — it builds the backup ZIP there, and PIN-gated saves are never kept on the device — so they need the connection."`,
    `"Some settings actions run on the till — it builds the backup ZIP there, and PIN-gated saves are never kept on the device — so they need the connection."`,
    1,
  ],
  [
    offlineNavFile,
    `"The rider screen follows live delivery assignments from the server — with no connection there is no channel carrying them."`,
    `"The rider screen follows delivery assignments from the till — with no connection there is no channel carrying them."`,
    1,
  ],
  [
    offlineNavFile,
    `"The delivery board follows live assignments from the server — with no connection there is no channel carrying them."`,
    `"The delivery board follows assignments from the till — with no connection there is no channel carrying them."`,
    1,
  ],
  [
    offlineNavFile,
    `"Reservations are decided by the server (table state, booking conflicts), so they can't be taken offline."`,
    `"Reservations are decided by the till (table state, booking conflicts), so they can't be taken while disconnected."`,
    1,
  ],
  [
    offlineNavFile,
    `"Menu import uploads a CSV file to the server — a file upload can't be queued offline, so import needs the connection."`,
    `"Menu import uploads a CSV file to the till — a file upload can't be queued while disconnected, so import needs the connection."`,
    1,
  ],
  [
    offlineNavFile,
    `"Backup export, validation and restore run on the server — it builds the ZIP there — so they need the connection."`,
    `"Backup export, validation and restore run on the till — it builds the ZIP there — so they need the connection."`,
    1,
  ],
  [
    offlineNavFile,
    `"The QR print sheet is a print view — it needs the printer channel and the live layout, so it stays online-only."`,
    `"The QR print sheet is a print view — it needs the printer channel and the current layout, so it stays connected-only."`,
    1,
  ],
  [
    offlineNavFile,
    `"Orders opens from the list saved on this device — this tab hasn't opened Orders while online yet, so its screen isn't saved here. Open Orders once while you're online and it will open offline too."`,
    `"Orders opens from the list saved on this device — this tab hasn't opened Orders while connected yet, so its screen isn't saved here. Open Orders once while you're connected and it will open while disconnected too."`,
    1,
  ],
  [
    offlineNavFile,
    `"This screen is served by the server, and its data isn't cached on this device yet — it opens when the internet returns."`,
    `"This screen is served by the till, and its data isn't cached on this device yet — it opens when the till connection returns."`,
    1,
  ],
  // ================= lib/customer-search-notice.ts =================
  [
    custNoticeFile,
    `"Offline — sirf pehle dekhe hue customers dikh rahe hain"`,
    `"Disconnected — sirf pehle dekhe hue customers dikh rahe hain"`,
    1,
  ],
  [
    custNoticeFile,
    `"Server se jawab nahi mila — sirf pehle dekhe hue customers dikh rahe hain"`,
    `"Till se jawab nahi mila — sirf pehle dekhe hue customers dikh rahe hain"`,
    1,
  ],
  // ================= Long-tail wording sweep =================
  // Every remaining user-visible offline/online/server phrase
  // across the role surfaces (inventory, KDS, login, PIN,
  // till notices, lib notices) becomes local till wording.
  // Counts generated from the post-patch tree; sequential
  // application keeps them exact.
  [join(appDir, "app", "agent", "AgentApp.tsx"), "keeps working offline", "keeps working without a connection", 1],
  [shellFile, "when back online", "when the till connection returns", 2],
  [shellFile, "You're offline", "Disconnected from the till", 2],
  [shellFile, "Still offline", "Still disconnected", 1],
  [shellFile, "queued offline", "queued while disconnected", 3],
  [shellFile, "while offline", "while disconnected", 10],
  [shellFile, "while online", "while connected", 4],
  [shellFile, "Can't reach the server", "Can't reach the till", 1],
  [shellFile, "on the server", "on the till", 1],
  [shellFile, "with the server", "with the till", 1],
  [join(appDir, "app", "components", "PendingRequestsStrip.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "components", "PendingRequestsStrip.tsx"), "while offline", "while disconnected", 1],
  [demandsFile, "when the internet returns", "when the till connection returns", 1],
  [demandsFile, "You're offline", "Disconnected from the till", 1],
  [demandsFile, "you&apos;re offline", "you&apos;re disconnected", 1],
  [demandsFile, "while online", "while connected", 1],
  [join(appDir, "app", "inventory", "InventoryApp.tsx"), "when the internet returns", "when the till connection returns", 6],
  [join(appDir, "app", "inventory", "InventoryApp.tsx"), "You're offline", "Disconnected from the till", 6],
  [join(appDir, "app", "inventory", "InventoryApp.tsx"), "with the server", "with the till", 1],
  [join(appDir, "app", "inventory", "QuickPurchaseDialog.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "inventory", "QuickPurchaseDialog.tsx"), "You're offline", "Disconnected from the till", 1],
  [kdsFile, "when the internet returns", "when the till connection returns", 5],
  [kdsFile, "Still offline", "Still disconnected", 1],
  [kdsFile, "on the server", "on the till", 4],
  [join(appDir, "app", "login", "page.tsx"), "when the internet returns", "when the till connection returns", 2],
  [join(appDir, "app", "login", "page.tsx"), "You're offline", "Disconnected from the till", 3],
  [join(appDir, "app", "login", "page.tsx"), "You&rsquo;re offline", "Disconnected from the till", 1],
  [join(appDir, "app", "login", "page.tsx"), "Could not reach the server", "Could not reach the till", 1],
  [join(appDir, "app", "login", "page.tsx"), "needs the server", "needs the till", 1],
  [join(appDir, "app", "login", "page.tsx"), "needs an internet connection", "needs the till connection", 2],
  [join(appDir, "app", "login", "page.tsx"), "check the internet connection", "check the till connection", 1],
  [join(appDir, "app", "menu", "import", "ImportManager.tsx"), "Could not reach the server", "Could not reach the till", 1],
  [sectionFile, "when the internet returns", "when the till connection returns", 2],
  [sectionFile, "You're offline", "Disconnected from the till", 2],
  [sectionFile, "queued offline", "queued while disconnected", 1],
  [sectionFile, "on the server", "on the till", 1],
  [ordersFile, "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "owner-dashboard", "CashierExpensesTab.tsx"), "when you're back online", "when the till connection returns", 2],
  [join(appDir, "app", "owner-dashboard", "CashierExpensesTab.tsx"), "when you&apos;re back online", "when the till connection returns", 1],
  [join(appDir, "app", "owner-dashboard", "CashierExpensesTab.tsx"), "queued offline", "queued while disconnected", 2],
  [join(appDir, "app", "owner-dashboard", "CashierExpensesTab.tsx"), "on the server", "on the till", 2],
  [join(appDir, "app", "pin", "page.tsx"), "You're back online", "You're connected again", 1],
  [join(appDir, "app", "pin", "page.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "pin", "page.tsx"), "when the internet is back", "when the till connection is back", 1],
  [join(appDir, "app", "pin", "page.tsx"), "You&rsquo;re offline", "Disconnected from the till", 1],
  [join(appDir, "app", "pin", "page.tsx"), "One online unlock", "One connected unlock", 1],
  [join(appDir, "app", "pin", "page.tsx"), "no offline unlock record", "no saved unlock record", 1],
  [join(appDir, "app", "pin", "page.tsx"), "unlock offline", "unlock while disconnected", 2],
  [join(appDir, "app", "pin", "page.tsx"), "Could not reach the server", "Could not reach the till", 2],
  [join(appDir, "app", "pin", "page.tsx"), "needs the server", "needs the till", 1],
  [join(appDir, "app", "pin", "page.tsx"), "with the server", "with the till", 3],
  [join(appDir, "app", "platform", "login", "page.tsx"), "Could not reach the server", "Could not reach the till", 1],
  [join(appDir, "app", "retail", "stock", "StockApp.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "retail", "stock", "StockApp.tsx"), "You're offline", "Disconnected from the till", 1],
  [riderFile, "when the internet returns", "when the till connection returns", 1],
  [riderFile, "You're offline", "Disconnected from the till", 1],
  [riderFile, "while offline", "while disconnected", 1],
  [riderFile, "with the server", "with the till", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "when back online", "when the till connection returns", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "You’re offline", "Disconnected from the till", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "Still offline", "Still disconnected", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "on the server", "on the till", 1],
  [join(appDir, "app", "store-management", "StoreApp.tsx"), "approval needs the internet", "approval needs the till connection", 1],
  [join(appDir, "app", "till", "DesiTill.tsx"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "app", "till", "DesiTill.tsx"), "queued offline", "queued while disconnected", 2],
  [join(appDir, "app", "till", "DesiTill.tsx"), "while offline", "while disconnected", 2],
  [tillFile, "when you're back online", "when the till connection returns", 1],
  [tillFile, "when you are back online", "when the till connection returns", 6],
  [tillFile, "when back online", "when the till connection returns", 6],
  [tillFile, "once the internet returns", "once the till connection returns", 2],
  [tillFile, "You&apos;re offline", "Disconnected from the till", 1],
  [tillFile, "You are offline", "Disconnected from the till", 4],
  [tillFile, "queued offline", "queued while disconnected", 19],
  [tillFile, "while offline", "while disconnected", 3],
  [tillFile, "while online", "while connected", 1],
  [tillFile, "keeps working offline", "keeps working without a connection", 1],
  [tillFile, "cannot be charged offline", "cannot be charged while disconnected", 4],
  [tillFile, "Can't reach the server", "Can't reach the till", 1],
  [tillFile, "needs the server", "needs the till", 4],
  // 35 at pin 12e19a06; 36 at 275d6c6d (Bill Req added one
  // comment occurrence in TillApp.tsx); 37 at 2788f788 (KOT
  // addition rounds added one comment occurrence).
  [tillFile, "on the server", "on the till", 37],
  [tillFile, "with the server", "with the till", 1],
  [join(appDir, "app", "till", "VoidModal.tsx"), "when you're back online", "when the till connection returns", 1],
  [join(appDir, "app", "till", "VoidModal.tsx"), "You're offline", "Disconnected from the till", 2],
  // 1 at pin 12e19a06; 2 at 275d6c6d (BillRequestedModal's
  // offline note carries the same wording); back to 1 at
  // 759675e7 (Bill Req not in this tree).
  [join(appDir, "app", "till", "WaiterOrdersModal.tsx"), "when you&apos;re back online", "when the till connection returns", 1],
  // 1 at pin 12e19a06; 2 at 275d6c6d (BillRequestedModal's
  // offline note carries the same wording); back to 1 at
  // 759675e7 (Bill Req not in this tree).
  [join(appDir, "app", "till", "WaiterOrdersModal.tsx"), "Offline — showing", "Disconnected — showing", 1],
  [waiterFile, "when the internet returns", "when the till connection returns", 1],
  [waiterFile, "on the server", "on the till", 4],
  [join(appDir, "lib", "client.ts"), "when the internet returns", "when the till connection returns", 1],
  [join(appDir, "lib", "client.ts"), "You're offline", "Disconnected from the till", 1],
  [join(appDir, "lib", "client.ts"), "You’re offline", "Disconnected from the till", 3],
  [join(appDir, "lib", "client.ts"), "while offline", "while disconnected", 1],
  [join(appDir, "lib", "client.ts"), "keeps working offline", "keeps working without a connection", 1],
  [join(appDir, "lib", "client.ts"), "Couldn't reach the server", "Couldn't reach the till", 3],
  [join(appDir, "lib", "client.ts"), "on the server", "on the till", 1],
  [join(appDir, "lib", "client.ts"), "with the server", "with the till", 1],
  [join(appDir, "lib", "client.ts"), "needs the internet once", "needs the till connection once", 1],
  [join(appDir, "lib", "client.ts"), "this needs the internet", "this needs the till connection", 1],
  [join(appDir, "lib", "my-today-offline.ts"), "when you're back online", "when the till connection returns", 3],
  [join(appDir, "lib", "my-today-offline.ts"), "You're offline", "Disconnected from the till", 1],
  [join(appDir, "lib", "my-today-offline.ts"), "queued offline", "queued while disconnected", 5],
  [join(appDir, "lib", "my-today-offline.ts"), "on the server", "on the till", 3],
  [join(appDir, "lib", "offline-saved-orders.ts"), "while offline", "while disconnected", 1],
  [join(appDir, "lib", "offline-saved-orders.ts"), "on the server", "on the till", 5],
  [join(appDir, "lib", "offline-status-bar.ts"), "You're offline", "Disconnected from the till", 3],
  [join(appDir, "lib", "offline-status-bar.ts"), "Can't reach the server", "Can't reach the till", 2],
  [join(appDir, "lib", "offline-voided.ts"), "when you're back online", "when the till connection returns", 5],
  [join(appDir, "lib", "offline-voided.ts"), "queued offline", "queued while disconnected", 4],
  [join(appDir, "lib", "offline-voided.ts"), "on the server", "on the till", 1],
  [join(appDir, "lib", "offline.ts"), "queued offline", "queued while disconnected", 1],
  [join(appDir, "lib", "offline.ts"), "while offline", "while disconnected", 3],
  [join(appDir, "lib", "offline.ts"), "on the server", "on the till", 7],
  [join(appDir, "lib", "waiter-send-route.ts"), "when the internet returns", "when the till connection returns", 1],

  // ================= Connect prompt at point of action =================
  // Owner, Nov 29: when the waiter taps Send while disconnected, a
  // Connect button appears there (same popup pattern as the till's
  // "Tab Connect Nahi Hai"). The send itself still proceeds — the
  // order queues (punch never stops) — and tapping Connect calls
  // the tablet bridge for an immediate reconnect attempt (probe +
  // discovery, no QR, no re-scan). The popup closes by itself the
  // moment the connection returns. The till popup's Connect
  // button gets the same bridge call (it only closed before).
  [
    waiterFile,
    `  const [hubReachable, setHubReachable] = useState(false);`,
    `  const [hubReachable, setHubReachable] = useState(false);
  // Desktop (owner, Nov 29): Send while disconnected shows the
  // Connect prompt at the point of action — the order still
  // queues (punch never stops); tapping Connect triggers an
  // immediate reconnect attempt via the tablet bridge. Closes
  // by itself when the connection returns.
  const [showConnectPrompt, setShowConnectPrompt] = useState(false);
  useEffect(() => {
    if (socketStatus === "live" || hubReachable) setShowConnectPrompt(false);
  }, [socketStatus, hubReachable]);`,
    1,
  ],
  [
    waiterFile,
    `    if (routeNow !== "server-first") {
      const blockNotice = await localBlockNotice();`,
    `    // Desktop (owner, Nov 29): a Send tapped while disconnected
    // shows the Connect prompt at the point of action. The send
    // itself still proceeds (queues — punch never stops).
    if (routeNow !== "server-first") setShowConnectPrompt(true);
    if (routeNow !== "server-first") {
      const blockNotice = await localBlockNotice();`,
    1,
  ],
  [
    waiterFile,
    `      {notice && (
        <div className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-300 shadow-sm">`,
    `      {showConnectPrompt && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="alertdialog"
          aria-modal="true"
          aria-label="Tab Connect Nahi Hai"
          data-desktop-connect-prompt="1"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-zinc-900 p-6 shadow-2xl">
            <div className="mb-4 flex items-center gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-red-500/20 text-2xl">
                ⚠️
              </span>
              <h2 className="text-xl font-bold text-red-400">
                Tab Connect Nahi Hai
              </h2>
            </div>
            <p className="mb-6 text-base text-zinc-200">
              Signal nahi hai — order save ho gaya hai, signal aate
              hi kitchen ko khud chala jayega. Abhi connect karne ke
              liye Connect dabayein.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  try {
                    (
                      window as unknown as {
                        KkrTablet?: { reconnect?: () => void };
                      }
                    ).KkrTablet?.reconnect?.();
                  } catch {
                    /* browser — the connection returns by itself */
                  }
                  setShowConnectPrompt(false);
                }}
                className="min-h-[48px] flex-1 rounded-xl bg-orange-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-orange-500 active:bg-orange-700"
              >
                Connect
              </button>
              <button
                onClick={() => setShowConnectPrompt(false)}
                className="min-h-[48px] flex-1 rounded-xl bg-zinc-700 px-6 py-3 text-lg font-bold text-white transition hover:bg-zinc-600 active:bg-zinc-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {notice && (
        <div className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-emerald-300 shadow-sm">`,
    1,
  ],
  [
    tillFile,
    `                <button
                  onClick={() => setNotConnected(false)}
                  className="min-h-[48px] flex-1 rounded-xl bg-orange-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-orange-500 active:bg-orange-700"
                >
                  Connect
                </button>`,
    `                <button
                  onClick={() => {
                    try {
                      (
                        window as unknown as {
                          KkrTablet?: { reconnect?: () => void };
                        }
                      ).KkrTablet?.reconnect?.();
                    } catch {
                      /* browser — the connection returns by itself */
                    }
                    setNotConnected(false);
                  }}
                  className="min-h-[48px] flex-1 rounded-xl bg-orange-600 px-6 py-3 text-lg font-bold text-white transition hover:bg-orange-500 active:bg-orange-700"
                >
                  Connect
                </button>`,
    1,
  ],

  // ================= Remove connection (unpair) =================
  // Owner, Nov 29: an in-app way to remove the saved till
  // connection so the device can pair fresh (till replaced,
  // wrong till paired, owner testing). Sits beside the Connect
  // button on the waiter + section headers; two-tap confirm;
  // calls the tablet bridge, which clears ONLY the saved
  // host/identity and returns to first pairing (discovery +
  // QR). POS data on the till PC is untouched.
  [
    waiterFile,
    `  }, [socketStatus, hubReachable]);`,
    `  }, [socketStatus, hubReachable]);
  // Desktop (owner, Nov 29): "Remove connection" unpairs this
  // device from the saved till — the tablet bridge clears the
  // saved host/identity and returns to first pairing. Two-tap
  // confirm so it is never tapped by accident; shown only
  // inside the tablet app (bridge present).
  const [hasTabletBridge, setHasTabletBridge] = useState(false);
  const [confirmRemoveConn, setConfirmRemoveConn] = useState(false);
  useEffect(() => {
    setHasTabletBridge(
      !!(window as unknown as { KkrTablet?: unknown }).KkrTablet,
    );
  }, []);`,
    1,
  ],
  [
    waiterFile,
    `            Connect
          </button>
          {/* "Till se connect" (Nov 20 2026): the AsanHub pairing`,
    `            Connect
          </button>
          {hasTabletBridge && (
            <button
              type="button"
              data-desktop-remove-connection="1"
              title="Remove the saved till connection from this device"
              aria-label="Remove connection"
              onClick={() => {
                if (!confirmRemoveConn) {
                  setConfirmRemoveConn(true);
                  window.setTimeout(() => setConfirmRemoveConn(false), 4000);
                  return;
                }
                setConfirmRemoveConn(false);
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { removeConnection?: () => void };
                    }
                  ).KkrTablet?.removeConnection?.();
                } catch {
                  /* ignore */
                }
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20 max-[640px]:hidden"
            >
              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          {/* "Till se connect" (Nov 20 2026): the AsanHub pairing`,
    1,
  ],
  [
    waiterFile,
    `            Connect
          </button>
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    `            Connect
          </button>
          {hasTabletBridge && (
            <button
              type="button"
              data-desktop-remove-connection="1"
              title="Remove the saved till connection from this device"
              aria-label="Remove connection"
              onClick={() => {
                if (!confirmRemoveConn) {
                  setConfirmRemoveConn(true);
                  window.setTimeout(() => setConfirmRemoveConn(false), 4000);
                  return;
                }
                setConfirmRemoveConn(false);
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { removeConnection?: () => void };
                    }
                  ).KkrTablet?.removeConnection?.();
                } catch {
                  /* ignore */
                }
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20"
            >
              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    1,
  ],
  [
    sectionFile,
    `  const [data, setData] = useState<MySectionData | null>(null);`,
    `  const [data, setData] = useState<MySectionData | null>(null);
  // Desktop (owner, Nov 29): "Remove connection" unpairs this
  // device from the saved till — the tablet bridge clears the
  // saved host/identity and returns to first pairing. Two-tap
  // confirm so it is never tapped by accident; shown only
  // inside the tablet app (bridge present).
  const [hasTabletBridge, setHasTabletBridge] = useState(false);
  const [confirmRemoveConn, setConfirmRemoveConn] = useState(false);
  useEffect(() => {
    setHasTabletBridge(
      !!(window as unknown as { KkrTablet?: unknown }).KkrTablet,
    );
  }, []);`,
    1,
  ],
  [
    sectionFile,
    `      <div className="flex items-start gap-3">`,
    `      <div className="flex flex-wrap items-start gap-3">`,
    1,
  ],
  [
    sectionFile,
    `          Connect
        </button>
      </div>`,
    `          Connect
        </button>
        {hasTabletBridge && (
          <button
            type="button"
            data-desktop-remove-connection="1"
            title="Remove the saved till connection from this device"
            aria-label="Remove connection"
            onClick={() => {
              if (!confirmRemoveConn) {
                setConfirmRemoveConn(true);
                window.setTimeout(() => setConfirmRemoveConn(false), 4000);
                return;
              }
              setConfirmRemoveConn(false);
              try {
                (
                  window as unknown as {
                    KkrTablet?: { removeConnection?: () => void };
                  }
                ).KkrTablet?.removeConnection?.();
              } catch {
                /* ignore */
              }
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20"
          >
            {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
          </button>
        )}
      </div>`,
    1,
  ],

  // ================= Update app button =================
  // Owner, Nov 29: a visible manual "Update app" button beside
  // Connect/Remove on the waiter + section headers (reachable
  // while connected). Calls the tablet bridge, which runs the
  // update check on demand — dialog when a newer APK exists,
  // a plain "App up to date hai" toast when already latest.
  [
    waiterFile,
    `              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          {/* "Till se connect" (Nov 20 2026): the AsanHub pairing`,
    `              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          {hasTabletBridge && (
            <button
              type="button"
              data-desktop-update-app="1"
              title="Check for a tablet app update"
              aria-label="Update app"
              onClick={() => {
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { updateApp?: () => void };
                    }
                  ).KkrTablet?.updateApp?.();
                } catch {
                  /* ignore */
                }
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised max-[640px]:hidden"
            >
              Update app
            </button>
          )}
          {/* "Till se connect" (Nov 20 2026): the AsanHub pairing`,
    1,
  ],
  [
    waiterFile,
    `              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    `              {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
            </button>
          )}
          {hasTabletBridge && (
            <button
              type="button"
              data-desktop-update-app="1"
              title="Check for a tablet app update"
              aria-label="Update app"
              onClick={() => {
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { updateApp?: () => void };
                    }
                  ).KkrTablet?.updateApp?.();
                } catch {
                  /* ignore */
                }
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
            >
              Update app
            </button>
          )}
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}`,
    1,
  ],
  [
    sectionFile,
    `            {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
          </button>
        )}
      </div>`,
    `            {confirmRemoveConn ? "Tap again to remove" : "Remove connection"}
          </button>
        )}
        {hasTabletBridge && (
          <button
            type="button"
            data-desktop-update-app="1"
            title="Check for a tablet app update"
            aria-label="Update app"
            onClick={() => {
              try {
                (
                  window as unknown as {
                    KkrTablet?: { updateApp?: () => void };
                  }
                ).KkrTablet?.updateApp?.();
              } catch {
                /* ignore */
              }
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
          >
            Update app
          </button>
        )}
      </div>`,
    1,
  ],
];

let waiter;
try {
  waiter = read(waiterFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${waiterFile}: ${e.message}`);
  process.exit(1);
}

if (waiter.includes('data-desktop-update-app')) {
  console.log("Mobile header + local-connection wording already present — patch skipped.");
  process.exit(0);
}

// DesktopTillQr.tsx (new file, like patch_qr's DesktopQrCard).
if (existsSync(tillQrFile) && !read(tillQrFile).includes("DesktopTillQr")) {
  console.error("DesktopTillQr.tsx exists but is not ours — refusing to overwrite.");
  process.exit(1);
}

// Sequential verify-apply: every count is checked against the
// file's CURRENT state, so overlapping anchors can never
// silently no-op. Nothing is written until every edit checks
// out — a drifted anchor aborts the whole patch.
const byFile = new Map();
const load = (f) => {
  if (!byFile.has(f)) byFile.set(f, read(f));
  return byFile.get(f);
};
for (const [file, find, replace, expected] of EDITS) {
  const src = load(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
  byFile.set(file, src.split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);
if (!existsSync(tillQrFile)) {
  writeFileSync(tillQrFile, TILL_QR);
  console.log("DesktopTillQr.tsx written.");
}
console.log(
  "Mobile header + local-connection wording applied (waiter name one line, phone row wraps + Connect copy; Live + Local-pairing chips removed everywhere; till Local-hub pill replaced by tablet-connect QR; status reads Connected; offline/server wording now local till wording).",
);
