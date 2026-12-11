// Desktop-only: Local Hub removal + connect state logic +
// cashier-screen tools (owner, Nov 29 2026 — GOVERNING SPEC
// "proper logic bnao ye soch k": the whole connect logic
// thought through first, then implemented in one pass).
//
// ================= CONNECT STATE LOGIC =================
// States (tablet/mobile in the offline desktop build):
//   S0 UNPAIRED    — no saved till (native prefs empty).
//                    Native setup screen (discovery + QR).
//   S1 CONNECTED   — saved till + reachable NOW (waiter:
//                    socket live or hub reachable; section:
//                    till probe OK). Header shows
//                    "● Connected" + Remove connection +
//                    Update app. Remove exists ONLY here.
//   S2 DISCONNECTED— saved till, unreachable (net off / till
//                    off). Header shows Connect + Update app
//                    ONLY. The POS keeps running (offline
//                    queue); Send to Kitchen shows the Connect
//                    prompt; the retry loop + network callback
//                    heal the connection by themselves.
//   S3 REMOVED     — user tapped Remove connection: the saved
//                    till is cleared in the tablet app, the
//                    loaded POS page is NEVER navigated away
//                    (no setup/login bounce), and the header
//                    presents exactly as S2 (Connect only).
//                    Next app launch starts at S0.
// Transitions:
//   S0 --QR scan (Settings card / cashier screen) or discovery
//        adopt--> save host+identity --> S1. (QR once — point 1)
//   S1 --net drop--> S2. WebView stays alive; NO dead recovery
//        screen for a configured tablet. (point 4)
//   S2 --signal returns--> S1 automatically (network callback +
//        retry loop + socket reconnect; no tap). (point 6)
//   S2 --Connect tap--> bridge.reconnect() (probe + discovery by
//        till identity, NO QR) --> S1. (points 7 + 9)
//   S1 --Remove tap (ONE tap)--> clear saved till, stop
//        targeting, NO navigation --> S3. (point 8)
//   S3 --Connect tap--> bridge.connect() (QR scan — a NEW first
//        pairing, only because the user removed it) --> S1.
//   S3 --app restart--> S0. S1/S2 --app restart--> saved host
//        loads --> S1 or S2 by reachability (QR never again).
//   S1/S2 --router IP change--> discovery follows the till's
//        stable identity to its new IP --> S1. (point 9)
// Header gating (waiter + section, both rows):
//   connectedNow = savedConnection && reachableNow
//   Connect button      : only when !connectedNow (point 2)
//   "● Connected" chip  : only when connectedNow (point 3)
//   Remove connection   : only bridge present && connectedNow
//                         (point 3); ONE tap removes (point 8)
//   Update app          : bridge present (unchanged)
//   "Till se connect"   : REMOVED — one connect action (point 2)
// savedConnection comes from the tablet bridge
// (hasSavedConnection()); in a plain browser (no bridge) the
// page itself was served by the till, so it counts as saved.
//
// ================= LOCAL HUB REMOVAL =================
// The web-POS Local Hub (AsanHub pairing) has NO place in the
// offline desktop app (owner, Nov 29): the sidebar entry, the
// in-place dialog, the Classic Cashier-menu entry and the
// Settings/Kitchen panel are all removed. The /local-hub page
// route itself stays in code (unreachable from the UI); the
// waiter-side HubPairDialog goes with its only opener (the
// "Till se connect" button). Tablet pairing in the offline
// build is the Tablet Connect (QR) flow only.
//
// ================= CASHIER-SCREEN TOOLS =================
// Classic hides the AppShell sidebar, so the cashier could not
// reach the tablet-connect QR, the license key setting or the
// sync settings from the till screen. A slim desktop-only row
// above the Desi counter (Classic + Cards) now carries all
// three: DesktopTillQr (existing), a license key button+modal
// (same Tauri commands as the sidebar), and a sync button+modal
// (shared useDesktopSync hook; role gate owner/supervisor/
// manager/cashier, same as the sidebar entry).
//
// Usage: node scripts/patch-remove-local-hub.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs LAST (after patch_mobile) — anchors on its output.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const shellFile = join(appDir, "app", "components", "AppShell.tsx");
const classicFile = join(appDir, "app", "till", "ClassicTillView.tsx");
const kitchenFile = join(appDir, "app", "settings", "kitchen", "KitchenManager.tsx");
const waiterFile = join(appDir, "app", "waiter", "WaiterApp.tsx");
const sectionFile = join(appDir, "app", "my-section", "MySectionApp.tsx");
const tillFile = join(appDir, "app", "till", "TillApp.tsx");
const toolsFile = join(appDir, "app", "till", "DesktopCashierTools.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// ================= DesktopCashierTools.tsx (new file) =================
const CASHIER_TOOLS = `"use client";

// Desktop app only (KKR Desktop POS shell): cashier-screen tools
// (owner, Nov 29 2026) — tablet-connect QR + license key + server
// sync settings in one slim row above the Desi counter. Classic
// hides the AppShell sidebar (where the QR card / license line /
// sync entry live for other screens), so the cashier reaches all
// three from here. Renders nothing in a normal browser —
// window.__TAURI__ exists only inside the desktop app, so the live
// web POS is unaffected. Injected at build time by
// scripts/patch-remove-local-hub.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";
import DesktopTillQr from "./DesktopTillQr";
import {
  desktopSyncIntervalText,
  desktopSyncLastSynced,
  desktopSyncStatusText,
  useDesktopSync,
} from "../components/AppShell";

type TauriInvoke = (cmd: string, args?: unknown) => Promise<unknown>;

function tauriInvoke(): TauriInvoke | null {
  const t = (
    window as unknown as { __TAURI__?: { core?: { invoke?: TauriInvoke } } }
  ).__TAURI__;
  return t?.core?.invoke ?? null;
}

const toolBtnCls =
  "inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-1 text-sm font-semibold text-ink2 shadow-sm transition hover:bg-raised";

// License key setting on the cashier screen (owner, Nov 29):
// same machine-code + monthly serial key flow as the sidebar
// footer / Settings card — days left always visible, Update
// renews. The key mechanism itself is unchanged.
function DesktopLicenseButton() {
  const [label, setLabel] = useState("License Key");
  const [machineCode, setMachineCode] = useState("");
  const [show, setShow] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const invoke = tauriInvoke();
    if (!invoke) return;
    let alive = true;
    invoke("get_license_info")
      .then((raw) => {
        if (!alive) return;
        const info = JSON.parse(raw as string) as {
          status: string;
          machine_code: string;
          expires: number;
          trial_days_left: number;
        };
        setMachineCode(info.machine_code || "");
        if (info.status === "trial") {
          setLabel("License: " + info.trial_days_left + " days left (trial)");
        } else if (info.status === "active") {
          const days = Math.max(
            0,
            Math.ceil((info.expires * 1000 - Date.now()) / 86400000),
          );
          setLabel("License: " + days + " days left");
        } else {
          setLabel("License: expired");
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const onActivate = async () => {
    const invoke = tauriInvoke();
    if (!invoke || busy) return;
    setBusy(true);
    setMsg("");
    try {
      const raw = (await invoke("activate_license", {
        key: keyInput.trim(),
      })) as string;
      const info = JSON.parse(raw) as { expires: number };
      const days = Math.max(
        0,
        Math.ceil((info.expires * 1000 - Date.now()) / 86400000),
      );
      setLabel("License: " + days + " days left");
      setMsg("Key lag gayi hai — " + days + " din mil gaye.");
      setKeyInput("");
    } catch {
      setMsg("Key ghalat hai — dobara check karein.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-desktop-cashier-license="1"
        title="License key update karein"
        aria-label="License key"
        onClick={() => setShow(true)}
        className={toolBtnCls}
      >
        {label}
      </button>
      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="License key"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
            <h2 className="mb-2 text-lg font-bold text-ink">License Key</h2>
            <p className="mb-1 text-sm text-muted">
              Machine code (ye code bhej kar key mangwayein):
            </p>
            <p className="mb-4 select-all rounded-lg bg-inset px-3 py-2 text-center text-base font-bold tracking-wider text-ink">
              {machineCode || "—"}
            </p>
            <input
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Key likhein (XXXX-XXXX-XXXX-XXXX)"
              className="mb-3 w-full rounded-lg border border-line bg-inset px-3 py-2.5 text-sm font-semibold text-ink outline-none"
            />
            {msg && <p className="mb-3 text-sm text-muted">{msg}</p>}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => void onActivate()}
                disabled={busy || !keyInput.trim()}
                className="min-h-11 flex-1 rounded-lg bg-(--desi-accent) px-4 py-2.5 text-sm font-bold text-(--desi-on-accent) transition disabled:opacity-50"
              >
                Update
              </button>
              <button
                type="button"
                onClick={() => setShow(false)}
                className="min-h-11 flex-1 rounded-lg border border-line px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-raised"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// Server Sync on the cashier screen (owner, Nov 29): the same
// controls + hook as the sidebar footer entry (target choice,
// Connected status, auto-sync, Sync now) — the cashier reaches
// them here because Classic hides the sidebar. Role gate is the
// caller's (owner/supervisor/manager/cashier).
function DesktopSyncButton() {
  const sync = useDesktopSync();
  const [show, setShow] = useState(false);
  const s = sync.settings;
  if (!s) return null;
  const st = desktopSyncStatusText(sync.status);
  return (
    <>
      <button
        type="button"
        data-desktop-cashier-sync="1"
        title="Server Sync"
        aria-label="Server Sync"
        onClick={() => setShow(true)}
        className={toolBtnCls}
      >
        Sync
        <span className={"text-xs font-bold " + st.cls}>{st.text}</span>
      </button>
      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Server Sync"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
            <h2 className="mb-3 text-lg font-bold text-ink">Server Sync</h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={sync.target}
                onChange={(e) => sync.setTarget(e.target.value)}
                aria-label="Sync server"
                className="min-w-64 flex-1 rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
              >
                <option value="staging">Staging — kkr.asanaipos.com</option>
                <option value="live">Live — pos.kkrrestaurant.com</option>
              </select>
              <span className={"text-sm font-bold " + st.cls}>{st.text}</span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <input
                type="email"
                value={sync.email}
                onChange={(e) => sync.setEmail(e.target.value)}
                placeholder="Sync login email"
                aria-label="Sync login email"
                className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
              />
              <input
                type="password"
                value={sync.password}
                onChange={(e) => sync.setPassword(e.target.value)}
                placeholder="Password (blank = keep saved)"
                aria-label="Sync login password"
                className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
              />
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">
                Sync {sync.enabled ? "ON" : "OFF"}
              </span>
              <button
                type="button"
                onClick={() => void sync.onToggleEnabled()}
                disabled={sync.busy}
                aria-pressed={sync.enabled}
                className="rounded-lg border border-line px-4 py-2 text-sm font-bold text-ink transition hover:bg-raised disabled:opacity-50"
              >
                {sync.enabled ? "Turn OFF" : "Turn ON"}
              </button>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">Sync every</span>
              <select
                value={sync.intervalMinutes}
                onChange={(e) => void sync.onIntervalChange(e.target.value)}
                disabled={sync.busy}
                aria-label="Sync interval"
                className="rounded-lg border border-line bg-panel px-3 py-2 text-sm font-semibold text-ink outline-none disabled:opacity-50"
              >
                <option value={0}>Auto (1 hour)</option>
                <option value={15}>Every 15 minutes</option>
                <option value={30}>Every 30 minutes</option>
                <option value={60}>Every hour</option>
                <option value={120}>Every 2 hours</option>
              </select>
            </div>
            <p className="mt-1 text-xs text-faint">
              Automatic sync runs in the background {desktopSyncIntervalText(sync.intervalMinutes)} when ON. OFF = no sync at all.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void sync.onSave()}
                disabled={sync.busy}
                className="bg-grad-primary rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => void sync.onSyncNow()}
                disabled={sync.busy}
                className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
              >
                Sync now
              </button>
            </div>
            <p className="mt-3 text-sm text-muted">
              Last synced:{" "}
              <span className="font-semibold text-ink">
                {desktopSyncLastSynced(s.lastSynced)}
              </span>
            </p>
            {sync.msg && (
              <p className="mt-2 text-sm font-medium text-muted">{sync.msg}</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-faint">
              All work runs offline on this PC. Sync only copies records to
              the chosen server for reports and backup — the till never
              waits for it.
            </p>
            <button
              type="button"
              onClick={() => setShow(false)}
              className="mt-4 min-h-11 w-full rounded-lg border border-line px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-raised"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default function DesktopCashierTools({ role }: { role: string }) {
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    setIsDesktop(tauriInvoke() !== null);
  }, []);
  if (!isDesktop) return null;
  const syncAllowed = ["owner", "supervisor", "manager", "cashier"].includes(
    (role || "").toLowerCase(),
  );
  return (
    <div
      data-desktop-cashier-tools="1"
      className="mx-4 mb-2 flex flex-wrap items-center gap-2"
    >
      <DesktopTillQr />
      <DesktopLicenseButton />
      {syncAllowed && <DesktopSyncButton />}
    </div>
  );
}
`;

// [file, find, replace, expectedCount] — applied sequentially,
// each count verified against the CURRENT state of the file.
const EDITS = [
  // ================= AppShell: Local Hub removal =================
  // Import.
  [shellFile, `import LocalHubQrPanel from "./LocalHubQrPanel";\n`, ``, 1],
  // NAV entry.
  [
    shellFile,
    `  // Local Hub pairing (owner order, Nov 20 2026): the cashier pairs
  // waiter tablets from the till without touching full Settings —
  // the same four roles as Printers, the same page gate. Sits right
  // next to Printers, under the same posture.
  { href: "/local-hub", label: "Local Hub", icon: IconSettings },
`,
    ``,
    1,
  ],
  // Role map entry.
  [
    shellFile,
    `  // Local Hub pairing (owner order, Nov 20 2026): the cashier pairs
  // waiter tablets — same four roles as Printers; the /local-hub
  // page gates the same list server-side.
  "/local-hub": ["owner", "supervisor", "manager", "cashier"],
`,
    ``,
    1,
  ],
  // goToPage (sidebar Find box) handler.
  [
    shellFile,
    `      // Local Hub (browser-check fix, Nov 20 2026): the sidebar
      // Find box opens the pairing panel as a dialog in place, the
      // same as the sidebar entry — a router push to /local-hub
      // would unmount the till and lose the working bill draft.
      if (item.href === "/local-hub") {
        setLocalHubOpen(true);
        return;
      }
`,
    ``,
    1,
  ],
  // Dialog open state.
  [
    shellFile,
    `  // Local Hub dialog (browser-check fix, Nov 20 2026): the sidebar
  // Local Hub entry opens the pairing panel as a dialog IN PLACE
  // instead of navigating to /local-hub — navigating unmounts the
  // till and loses the working (unsaved) bill draft. The /local-hub
  // route still works as a direct page for anyone opening that URL.
  const [localHubOpen, setLocalHubOpen] = useState(false);
`,
    ``,
    1,
  ],
  // Desktop sidebar navLink special-case.
  [
    shellFile,
    `    // Local Hub (browser-check fix, Nov 20 2026): the sidebar entry
    // opens the pairing panel as a dialog IN PLACE — exactly like
    // the Classic counter's Cashier-menu entry. Navigating to
    // /local-hub unmounts the till and the working (unsaved) bill
    // draft is lost on the way back. The URL never changes, the
    // page behind stays mounted, and the bill is untouched on
    // close. The NAV entry itself stays (the role gate + label are
    // pinned by the local-hub-cashier test) and /local-hub still
    // works as a direct page. Offline taps open the dialog too —
    // the hub is the LAN offline path, so it must not be blocked
    // by the offline-nav intercept.
    if (item.href === "/local-hub") {
      return (
        <button
          key={item.href}
          type="button"
          title={item.label}
          aria-label={item.label}
          onClick={() => setLocalHubOpen(true)}
          className={\`shell-navlink group relative flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 \${
            active
              ? "bg-grad-primary text-white shadow-md brand-sel-shadow"
              : "text-muted brand-navhover hover:text-ink"
          }\`}
        >
          <I className="h-5 w-5 shrink-0" />
          <span className="shell-navlabel">{item.label}</span>
        </button>
      );
    }
`,
    ``,
    1,
  ],
  // Mobile nav special-case.
  [
    shellFile,
    `                // Local Hub (browser-check fix, Nov 20 2026): same
                // in-place dialog as the desktop sidebar — never a
                // navigation, so the working bill draft survives.
                if (item.href === "/local-hub") {
                  return (
                    <button
                      key={item.href}
                      type="button"
                      onClick={() => setLocalHubOpen(true)}
                      aria-label={item.label}
                      className={\`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 \${
                        active
                          ? "bg-grad-primary text-white shadow-sm brand-sel-shadow"
                          : "bg-inset text-muted hover:text-ink"
                      }\`}
                    >
                      <I className="h-4 w-4" />
                      {item.label}
                    </button>
                  );
                }
`,
    ``,
    1,
  ],
  // Dialog render.
  [
    shellFile,
    `      {/* Local Hub dialog (browser-check fix, Nov 20 2026): the
          sidebar entry opens the SAME shared pairing panel the
          /local-hub page and the Classic counter's Cashier menu
          render — as a dialog over the current screen, never a
          navigation. The till behind stays mounted, so the working
          (unsaved) bill draft survives the open and the close.
          Cashier surface: the bare panel, no rotate (canRotate
          defaults false — rotating unpairs every waiter tablet). */}
      {localHubOpen && (
        <Modal onClose={() => setLocalHubOpen(false)}>
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
            <div
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6"
              role="dialog"
              aria-modal="true"
              aria-label="Local Hub"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-lg font-semibold tracking-tight text-ink">
                  Local Hub
                </h3>
                <DialogCloseButton onClose={() => setLocalHubOpen(false)} />
              </div>
              <div className="mt-3">
                <LocalHubQrPanel />
              </div>
            </div>
          </div>
        </Modal>
      )}
`,
    ``,
    1,
  ],
  // Export the sync hook + helpers for the cashier-screen tools.
  [shellFile, `function useDesktopSync() {`, `export function useDesktopSync() {`, 1],
  [
    shellFile,
    `function desktopSyncStatusText(`,
    `export function desktopSyncStatusText(`,
    1,
  ],
  [
    shellFile,
    `function desktopSyncLastSynced(`,
    `export function desktopSyncLastSynced(`,
    1,
  ],
  [
    shellFile,
    `function desktopSyncIntervalText(`,
    `export function desktopSyncIntervalText(`,
    1,
  ],

  // ================= ClassicTillView: Local Hub removal =================
  [classicFile, `import LocalHubQrPanel from "../components/LocalHubQrPanel";\n`, ``, 1],
  [classicFile, `  | "local-hub"\n`, ``, 1],
  [
    classicFile,
    `      {cashierFeature === "local-hub" && (
        <CashierPanel title="Local Hub" onClose={closeCashierFeature}>
          <LocalHubQrPanel />
        </CashierPanel>
      )}
`,
    ``,
    1,
  ],
  [
    classicFile,
    `  {
    id: "local-hub",
    label: "Local Hub",
    hint: "Pair waiter tablets — the QR code for this till",
  },
`,
    ``,
    1,
  ],

  // ================= KitchenManager: Local Hub removal =================
  [
    kitchenFile,
    `import LocalHubQrPanel from "../../components/LocalHubQrPanel";\n`,
    ``,
    1,
  ],
  [
    kitchenFile,
    `      {/* Local Hub pairing — shared panel (Nov 20 2026): the same
          QR the cashier sees on /local-hub and in the Classic
          counter menu. One component, one payload. canRotate here
          ONLY: the admin panel keeps the secret-rotate button;
          the cashier surfaces render the panel without it, so a
          cashier can never unpair all waiter tablets by accident. */}
      <LocalHubQrPanel canRotate />

`,
    ``,
    1,
  ],

  // ================= WaiterApp: connect state logic =================
  // HubPairDialog import + dialog go with their only opener.
  [waiterFile, `import HubPairDialog from "./HubPairDialog";\n`, ``, 1],
  [waiterFile, `  clearHubProbeCache,\n`, ``, 1],
  [
    waiterFile,
    `  function handleHubPaired(p: LocalHubPairing) {
    clearHubProbeCache();
    setHubPairing(p);
    setNotice("Till se jurr gaya ✓ — net band ho to bhi order till tak pahunchega.");
  }
`,
    ``,
    1,
  ],
  [waiterFile, `  const [hubPairOpen, setHubPairOpen] = useState(false);\n`, ``, 1],
  // Remove-connection comment + two-tap state -> one-tap logic.
  [
    waiterFile,
    `  // Desktop (owner, Nov 29): "Remove connection" unpairs this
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
  }, []);
`,
    `  // Desktop (owner, Nov 29): "Remove connection" unpairs this
  // device from the saved till — ONE tap clears the saved
  // host/identity in the tablet app and the header flips to
  // the disconnected state (Connect only). The loaded POS page
  // is never navigated away (no login bounce). Shown only
  // inside the tablet app (bridge present) AND only while
  // connected (see connectedNow below).
  const [hasTabletBridge, setHasTabletBridge] = useState(false);
  useEffect(() => {
    setHasTabletBridge(
      !!(window as unknown as { KkrTablet?: unknown }).KkrTablet,
    );
  }, []);
  // Desktop (owner, Nov 29 2026 — connect state logic): the
  // saved till connection lives in the tablet app; the header
  // gates on it. CONNECTED = saved + reachable now; only then
  // do "● Connected" + Remove connection show. DISCONNECTED =
  // Connect only. No bridge (browser) = the page itself came
  // from the till, so it counts as saved.
  const [savedConnection, setSavedConnection] = useState(true);
  useEffect(() => {
    const read = () => {
      try {
        const bridge = (
          window as unknown as {
            KkrTablet?: { hasSavedConnection?: () => boolean };
          }
        ).KkrTablet;
        if (bridge?.hasSavedConnection)
          setSavedConnection(Boolean(bridge.hasSavedConnection()));
      } catch {
        /* keep last known */
      }
    };
    read();
    const id = window.setInterval(read, 5000);
    return () => window.clearInterval(id);
  }, []);
  const connectedNow =
    savedConnection && (socketStatus === "live" || hubReachable);
`,
    1,
  ],
  // Desktop row: Connect only while disconnected + Connected chip.
  [
    waiterFile,
    `          {/* Connect (owner, Nov 29 2026): scan-and-connect
              to the till from inside the account — the tablet
              bridge opens the QR scanner; elsewhere a reload
              reconnects. */}
          <button
            type="button"
            data-desktop-connect="1"
            title="Reconnect to the till"
            aria-label="Connect to till"
            onClick={() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void } }).KkrTablet;
              if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised max-[640px]:hidden"
          >
            Connect
          </button>
`,
    `          {/* Connect (owner, Nov 29 2026): ONE connect action,
              shown ONLY while disconnected. Paired already ->
              immediate reconnect attempt (probe + discovery by
              till identity, no QR — QR is once, at first
              pairing); unpaired -> the QR scanner. Elsewhere a
              reload reconnects. While connected the
              "● Connected" status takes its place. */}
          {!connectedNow && (
            <button
              type="button"
              data-desktop-connect="1"
              title="Reconnect to the till"
              aria-label="Connect to till"
              onClick={() => {
                const bridge = (window as unknown as { KkrTablet?: { connect?: () => void; reconnect?: () => void } }).KkrTablet;
                if (bridge && savedConnection && bridge.reconnect) bridge.reconnect();
                else if (bridge?.connect) bridge.connect();
                else window.location.reload();
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised max-[640px]:hidden"
            >
              Connect
            </button>
          )}
          {connectedNow && (
            <span
              data-desktop-connected="1"
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-300 max-[640px]:hidden"
            >
              ● Connected
            </span>
          )}
`,
    1,
  ],
  // Desktop row: Remove — connected-only, ONE tap.
  [
    waiterFile,
    `          {hasTabletBridge && (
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
`,
    `          {hasTabletBridge && connectedNow && (
            <button
              type="button"
              data-desktop-remove-connection="1"
              title="Remove the saved till connection from this device"
              aria-label="Remove connection"
              onClick={() => {
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { removeConnection?: () => void };
                    }
                  ).KkrTablet?.removeConnection?.();
                } catch {
                  /* ignore */
                }
                setSavedConnection(false);
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20 max-[640px]:hidden"
            >
              Remove connection
            </button>
          )}
`,
    1,
  ],
  // Desktop row: "Till se connect" removed (one connect action).
  [
    waiterFile,
    `          {/* "Till se connect" (Nov 20 2026): the AsanHub pairing
              entry — the till's QR was unscannable until this
              existed (no scan UI anywhere in the waiter app).
              Unpaired it is the amber call to pair; paired it
              opens the same dialog to view / re-pair. */}
          <button
            type="button"
            onClick={() => setHubPairOpen(true)}
            className={\`inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 py-2 text-sm font-medium shadow-sm transition max-[640px]:hidden \${hubPairing ? "border-line bg-panel text-ink2 hover:bg-raised" : "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"}\`}
          >
            {hubPairing ? "Local Hub" : "Till se connect"}
          </button>
`,
    ``,
    1,
  ],
  // Phone row: Connect only while disconnected + Connected chip.
  [
    waiterFile,
    `          {/* Connect (phone row): same scan-and-connect as the
              row-1 copy above, which hides at <=640px so the
              restaurant name keeps its width. */}
          <button
            type="button"
            data-desktop-connect="phone"
            title="Reconnect to the till"
            aria-label="Connect to till"
            onClick={() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void } }).KkrTablet;
              if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
          >
            Connect
          </button>
`,
    `          {/* Connect (phone row): same ONE connect action as
              the row-1 copy above — only while disconnected;
              "● Connected" takes its place while connected. */}
          {!connectedNow && (
            <button
              type="button"
              data-desktop-connect="phone"
              title="Reconnect to the till"
              aria-label="Connect to till"
              onClick={() => {
                const bridge = (window as unknown as { KkrTablet?: { connect?: () => void; reconnect?: () => void } }).KkrTablet;
                if (bridge && savedConnection && bridge.reconnect) bridge.reconnect();
                else if (bridge?.connect) bridge.connect();
                else window.location.reload();
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
            >
              Connect
            </button>
          )}
          {connectedNow && (
            <span
              data-desktop-connected="phone"
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-300"
            >
              ● Connected
            </span>
          )}
`,
    1,
  ],
  // Phone row: Remove — connected-only, ONE tap.
  [
    waiterFile,
    `          {hasTabletBridge && (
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
`,
    `          {hasTabletBridge && connectedNow && (
            <button
              type="button"
              data-desktop-remove-connection="1"
              title="Remove the saved till connection from this device"
              aria-label="Remove connection"
              onClick={() => {
                try {
                  (
                    window as unknown as {
                      KkrTablet?: { removeConnection?: () => void };
                    }
                  ).KkrTablet?.removeConnection?.();
                } catch {
                  /* ignore */
                }
                setSavedConnection(false);
              }}
              className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20"
            >
              Remove connection
            </button>
          )}
`,
    1,
  ],
  // Phone row: "Till se connect" removed.
  [
    waiterFile,
    `          <button
            type="button"
            onClick={() => setHubPairOpen(true)}
            className={\`inline-flex min-h-11 shrink-0 items-center rounded-lg border px-3 py-2 text-sm font-medium shadow-sm transition \${hubPairing ? "border-line bg-panel text-ink2 hover:bg-raised" : "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"}\`}
          >
            {hubPairing ? "Local Hub" : "Till se connect"}
          </button>
`,
    ``,
    1,
  ],
  // HubPairDialog render removed (its only openers are gone).
  [
    waiterFile,
    `      {/* "Till se connect" — AsanHub pairing (Nov 20 2026). */}
      {hubPairOpen && tenantId && (
        <HubPairDialog
          waiterName={me?.name ?? null}
          tenantId={tenantId}
          tenantName={me?.tenantName ?? null}
          existing={hubPairing}
          hubReachable={hubReachable}
          onPaired={handleHubPaired}
          onClose={() => setHubPairOpen(false)}
        />
      )}
`,
    ``,
    1,
  ],

  // ================= MySectionApp: connect state logic =================
  [
    sectionFile,
    `  // Desktop (owner, Nov 29): "Remove connection" unpairs this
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
  }, []);
`,
    `  // Desktop (owner, Nov 29): "Remove connection" unpairs this
  // device from the saved till — ONE tap clears the saved
  // host/identity in the tablet app and the header flips to
  // the disconnected state (Connect only). The loaded POS page
  // is never navigated away (no login bounce). Shown only
  // inside the tablet app (bridge present) AND only while
  // connected (see connectedNow below).
  const [hasTabletBridge, setHasTabletBridge] = useState(false);
  useEffect(() => {
    setHasTabletBridge(
      !!(window as unknown as { KkrTablet?: unknown }).KkrTablet,
    );
  }, []);
  // Desktop (owner, Nov 29 2026 — connect state logic): the
  // saved till connection lives in the tablet app; the header
  // gates on it. CONNECTED = saved + till reachable now (a
  // same-origin probe — this page is served by the till PC, so
  // any HTTP answer means the till is there); only then do
  // "● Connected" + Remove connection show. DISCONNECTED =
  // Connect only. No bridge (browser) = the page itself came
  // from the till, so it counts as saved.
  const [savedConnection, setSavedConnection] = useState(true);
  const [tillReachable, setTillReachable] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        const bridge = (
          window as unknown as {
            KkrTablet?: { hasSavedConnection?: () => boolean };
          }
        ).KkrTablet;
        if (bridge?.hasSavedConnection)
          setSavedConnection(Boolean(bridge.hasSavedConnection()));
      } catch {
        /* keep last known */
      }
    };
    read();
    const id = window.setInterval(read, 5000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    let alive = true;
    const probe = async () => {
      try {
        const res = await fetch("/api/me", { method: "GET", cache: "no-store" });
        // Desktop (owner, Dec 3 2026): only a real OK answer
        // counts as reachable — a 401/500 from a half-up till
        // must never paint "Connected".
        if (alive) setTillReachable(res.ok);
      } catch {
        if (alive) setTillReachable(false);
      }
    };
    void probe();
    const id = window.setInterval(() => void probe(), 5000);
    const onOnline = () => void probe();
    const onOffline = () => {
      if (alive) setTillReachable(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      alive = false;
      window.clearInterval(id);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  const connectedNow = savedConnection && tillReachable;
`,
    1,
  ],
  // Section header: Connect only while disconnected + Connected chip.
  [
    sectionFile,
    `        {/* Connect (owner, Nov 29 2026): scan-and-connect to
            the till from inside the account — the tablet
            bridge opens the QR scanner; elsewhere a reload
            reconnects. */}
        <button
          type="button"
          data-desktop-connect="1"
          title="Reconnect to the till"
          aria-label="Connect to till"
          onClick={() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void } }).KkrTablet;
              if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }}
          className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
        >
          Connect
        </button>
`,
    `        {/* Connect (owner, Nov 29 2026): ONE connect action,
            shown ONLY while disconnected. Paired already ->
            immediate reconnect attempt (probe + discovery by
            till identity, no QR — QR is once, at first
            pairing); unpaired -> the QR scanner. Elsewhere a
            reload reconnects. While connected the
            "● Connected" status takes its place. */}
        {!connectedNow && (
          <button
            type="button"
            data-desktop-connect="1"
            title="Reconnect to the till"
            aria-label="Connect to till"
            onClick={() => {
              const bridge = (window as unknown as { KkrTablet?: { connect?: () => void; reconnect?: () => void } }).KkrTablet;
              if (bridge && savedConnection && bridge.reconnect) bridge.reconnect();
              else if (bridge?.connect) bridge.connect();
              else window.location.reload();
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-line3 bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition hover:bg-raised"
          >
            Connect
          </button>
        )}
        {connectedNow && (
          <span
            data-desktop-connected="1"
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-300"
          >
            ● Connected
          </span>
        )}
`,
    1,
  ],
  // Section header: Remove — connected-only, ONE tap.
  [
    sectionFile,
    `        {hasTabletBridge && (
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
`,
    `        {hasTabletBridge && connectedNow && (
          <button
            type="button"
            data-desktop-remove-connection="1"
            title="Remove the saved till connection from this device"
            aria-label="Remove connection"
            onClick={() => {
              try {
                (
                  window as unknown as {
                    KkrTablet?: { removeConnection?: () => void };
                  }
                ).KkrTablet?.removeConnection?.();
              } catch {
                /* ignore */
              }
              setSavedConnection(false);
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 shadow-sm transition hover:bg-red-500/20"
          >
            Remove connection
          </button>
        )}
`,
    1,
  ],

  // ================= TillApp: cashier-screen tools row =================
  [
    tillFile,
    `import DesktopTillQr from "./DesktopTillQr";\n`,
    `import DesktopTillQr from "./DesktopTillQr";\nimport DesktopCashierTools from "./DesktopCashierTools";\n`,
    1,
  ],
  [
    tillFile,
    `        <DesiTill
          tenantName={tenantName}
`,
    `        {/* Desktop (owner, Nov 29 2026): cashier-screen tools —
            tablet-connect QR + license key + sync settings —
            above the Desi counter. Classic hides the AppShell
            sidebar (where these live for other screens), so the
            cashier reaches all three from here. Desktop shell
            only — renders nothing in a browser. */}
        <DesktopCashierTools role={myRole} />
        <DesiTill
          tenantName={tenantName}
`,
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

if (waiter.includes("data-desktop-connected")) {
  console.log("Local Hub removal + connect state logic already present — patch skipped.");
  process.exit(0);
}

// DesktopCashierTools.tsx (new file, like patch_qr's DesktopQrCard).
if (existsSync(toolsFile) && !read(toolsFile).includes("DesktopCashierTools")) {
  console.error("DesktopCashierTools.tsx exists but is not ours — refusing to overwrite.");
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
if (!existsSync(toolsFile)) {
  writeFileSync(toolsFile, CASHIER_TOOLS);
  console.log("DesktopCashierTools.tsx written.");
}
console.log(
  "Local Hub removal + connect state logic applied (sidebar entry + dialog + Classic menu + Kitchen panel gone; Till se connect gone; Connect only while disconnected; Connected + Remove only while connected; Remove is one tap; cashier-screen QR + license + sync tools above the Desi counter).",
);
