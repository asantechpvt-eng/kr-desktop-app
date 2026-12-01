// Desktop-only Server Sync patches (owner, Nov 28): choose WHICH
// subdomain the desktop app syncs with (live pos.kkrrestaurant.com
// by default — owner, Nov 30 2026; staging kkr.asanaipos.com
// stays selectable), see the connection status next to it, and
// offline work copies up to the chosen server. The restaurant
// NEVER depends on the subdomain — all work happens offline on
// the till PC; the copy exists for the AsanAI agent's record
// answers + backup. Sync is ON by default (Nov 30 2026) and
// persistent; it runs in the background at the chosen interval
// (hourly by default — owner, Dec 1 2026). The
// login is captured at desktop sign-in
// (scripts/patch-sync-login-capture.mjs) so nobody has to open
// these controls for sync to connect.
//
// 1. Settings gets DesktopSyncCard (new file + import/render in
//    settings/page.tsx, right after the DesktopQrCard the QR patch
//    adds): target picker, status, email/password, ON/OFF toggle,
//    "Sync now", last-synced line.
// 2. AppShell gets DesktopSyncFooter: a sidebar-footer entry that
//    opens the same controls in a modal. ACCESS RULE (owner,
//    Nov 28): cashier, owner and manager must ALL reach the sync
//    setting — the Settings page is role-gated away from cashiers,
//    so the footer entry is the cashier's door (supervisor too;
//    waiter/section/rider never see it).
//
// Both render nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Applied ONLY to desktop builds; live itself is never patched.
// Must run AFTER scripts/patch-version-update.mjs (anchors on its
// DesktopVersionUpdate line) and scripts/patch-qr-pairing.mjs
// (anchors on the QR card lines).
//
// Usage: node scripts/patch-sync-settings.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const shellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
const settingsFile = join(posRepo, "apps", "app", "app", "settings", "page.tsx");
const cardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopSyncCard.tsx");

// The shared form logic, written once here and emitted into both
// surfaces (the license precedent: gate + card duplicate the small
// form rather than cross-importing between patched files).
const FORM_HOOK = `type DesktopSyncSettings = {
  target: string;
  baseUrl: string;
  email: string;
  enabled: boolean;
  intervalMinutes: number;
  lastSynced: string | null;
  status: string;
  statusAt: number;
};

function useDesktopSync() {
  const [settings, setSettings] = useState<DesktopSyncSettings | null>(null);
  const [target, setTarget] = useState("live");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState(0);
  const [status, setStatus] = useState("unknown");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const apply = useCallback((raw: string) => {
    const s = JSON.parse(raw) as DesktopSyncSettings;
    setSettings(s);
    setTarget(s.target || "live");
    setEmail(s.email || "");
    setEnabled(Boolean(s.enabled));
    setIntervalMinutes(
      typeof s.intervalMinutes === "number" ? s.intervalMinutes : 0,
    );
    if (s.status) setStatus(s.status);
  }, []);

  const check = useCallback(async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    try {
      const s: string = await t.core.invoke("check_sync_connection");
      setStatus(s);
    } catch {
      setStatus("unreachable");
    }
  }, []);

  const load = useCallback(async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    try {
      const raw: string = await t.core.invoke("get_sync_settings");
      apply(raw);
    } catch {
      // Shell unreachable — stay hidden rather than showing a
      // broken control.
    }
  }, [apply]);

  useEffect(() => {
    void load();
    void check();
    const id = setInterval(() => {
      void load();
      void check();
    }, 60000);
    return () => clearInterval(id);
  }, [load, check]);

  const onSave = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    setBusy(true);
    setMsg("");
    try {
      const raw: string = await t.core.invoke("save_sync_settings", {
        target,
        email: email.trim(),
        // Trimmed like the email: a pasted password with a stray
        // trailing space/newline must not fail login forever
        // (owner's PC, Nov 29 2026 — "Login failed" with no hint).
        password: password.trim() ? password.trim() : null,
        enabled,
        intervalMinutes,
      });
      apply(raw);
      setPassword("");
      setMsg("Settings saved.");
      void check();
    } catch {
      setMsg("Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // Clear Sync ON/OFF (owner, Dec 1 2026): one tap, saved
  // immediately — no separate Save press. OFF means the
  // auto-sync loop runs no cycle at all (zero load) and the
  // status reads Off; ON resumes background cycles.
  const onToggleEnabled = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    const next = !enabled;
    setBusy(true);
    setMsg("");
    try {
      const raw: string = await t.core.invoke("save_sync_settings", {
        target,
        email: email.trim(),
        password: null,
        enabled: next,
        intervalMinutes,
      });
      apply(raw);
      setMsg(
        next
          ? "Sync ON — records copy in the background."
          : "Sync OFF — nothing will sync until you turn it on.",
      );
      if (next) void check();
    } catch {
      setMsg("Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  // Sync interval (owner, Dec 1 2026): saved immediately on
  // change, same pattern as the ON/OFF toggle. 0 = Auto
  // (1 hour — the safe default); the shell clamps anything
  // unknown to 60 minutes, so the till can never be given a
  // load-heavy cadence by accident.
  const onIntervalChange = async (value: string) => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    const next = Number(value);
    setBusy(true);
    setMsg("");
    try {
      const raw: string = await t.core.invoke("save_sync_settings", {
        target,
        email: email.trim(),
        password: null,
        enabled,
        intervalMinutes: next,
      });
      apply(raw);
      setMsg("Sync interval saved.");
    } catch {
      setMsg("Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const onSyncNow = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    setBusy(true);
    setMsg("");
    try {
      const r: string = await t.core.invoke("run_sync_now");
      setMsg(
        r === "already_running"
          ? "Sync is already running…"
          : "Sync started — records copy in the background.",
      );
      // Poll a few times so the status + Last synced refresh the
      // moment the background run lands — the status must clear
      // by itself, never sit stale until the next 60 s tick.
      for (let i = 1; i <= 6; i++) {
        setTimeout(() => {
          void load();
          void check();
        }, 5000 * i);
      }
    } catch {
      setMsg("Could not start sync. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return {
    settings, target, setTarget, email, setEmail, password, setPassword,
    enabled, setEnabled, intervalMinutes, status, msg, busy, onSave, onSyncNow, onToggleEnabled, onIntervalChange,
  };
}

function desktopSyncStatusText(status: string): { text: string; cls: string } {
  if (status === "off") return { text: "Off", cls: "text-muted" };
  if (status === "connected") return { text: "Connected", cls: "text-emerald-400" };
  if (status === "held") return { text: "Connected — sales waiting", cls: "text-amber-400" };
  if (status === "login_failed") return { text: "Login failed", cls: "text-red-400" };
  if (status === "error") return { text: "Sync error", cls: "text-red-400" };
  if (status === "unreachable") return { text: "Not connected", cls: "text-red-400" };
  return { text: "Checking…", cls: "text-muted" };
}

function desktopSyncIntervalText(intervalMinutes: number): string {
  if (intervalMinutes === 15) return "every 15 minutes";
  if (intervalMinutes === 30) return "every 30 minutes";
  if (intervalMinutes === 120) return "every 2 hours";
  return "every hour";
}

function desktopSyncLastSynced(lastSynced: string | null): string {
  if (!lastSynced) return "Never";
  const d = new Date(lastSynced);
  return Number.isNaN(d.getTime())
    ? "Never"
    : d.toLocaleString("en-PK", {
        day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
      });
}
`;

const FORM_JSX = (sync) => `      <div className="flex flex-wrap items-center gap-2">
        <select
          value={${sync}.target}
          onChange={(e) => ${sync}.setTarget(e.target.value)}
          aria-label="Sync server"
          className="min-w-64 flex-1 rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
        >
          <option value="live">Live — pos.kkrrestaurant.com</option>
          <option value="staging">Staging — kkr.asanaipos.com</option>
        </select>
        <span className={"text-sm font-bold " + desktopSyncStatusText(${sync}.status).cls}>
          {desktopSyncStatusText(${sync}.status).text}
        </span>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input
          type="email"
          value={${sync}.email}
          onChange={(e) => ${sync}.setEmail(e.target.value)}
          placeholder="Sync login email"
          aria-label="Sync login email"
          className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
        />
        <input
          type="password"
          value={${sync}.password}
          onChange={(e) => ${sync}.setPassword(e.target.value)}
          placeholder="Password (blank = keep saved)"
          aria-label="Sync login password"
          className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-ink">
          Sync {${sync}.enabled ? "ON" : "OFF"}
        </span>
        <button
          type="button"
          onClick={() => void ${sync}.onToggleEnabled()}
          disabled={${sync}.busy}
          aria-pressed={${sync}.enabled}
          className="rounded-lg border border-line px-4 py-2 text-sm font-bold text-ink transition hover:bg-raised disabled:opacity-50"
        >
          {${sync}.enabled ? "Turn OFF" : "Turn ON"}
        </button>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-ink">Sync every</span>
        <select
          value={${sync}.intervalMinutes}
          onChange={(e) => void ${sync}.onIntervalChange(e.target.value)}
          disabled={${sync}.busy}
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
        Automatic sync runs in the background {desktopSyncIntervalText(${sync}.intervalMinutes)} when ON. OFF = no sync at all.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void ${sync}.onSave()}
          disabled={${sync}.busy}
          className="bg-grad-primary rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          onClick={() => void ${sync}.onSyncNow()}
          disabled={${sync}.busy}
          className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
        >
          Sync now
        </button>
      </div>
      <p className="mt-3 text-sm text-muted">
        Last synced:{" "}
        <span className="font-semibold text-ink">
          {desktopSyncLastSynced(${sync}.settings?.lastSynced ?? null)}
        </span>
      </p>
      {${sync}.msg && <p className="mt-2 text-sm font-medium text-muted">{${sync}.msg}</p>}
      <p className="mt-3 text-xs leading-relaxed text-faint">
        All work runs offline on this PC. Sync only copies records to
        the chosen server for reports and backup — the till never
        waits for it.
      </p>`;

const CARD_FILE = `"use client";

// Desktop app only (KKR Desktop POS shell): the Server Sync card in
// Settings — pick the subdomain (live by default; staging stays
// selectable), see the connection status, save the sync login,
// turn automatic sync ON/OFF (ON by default), run a sync now, and
// see when records last synced. The login is captured at desktop
// sign-in, so this card is for manual control only. The
// restaurant never depends on the subdomain: all work happens
// offline on this PC; the copy exists for the AsanAI agent's
// record answers + backup. Renders nothing in a normal browser —
// window.__TAURI__ exists only inside the desktop app, so the
// live web POS is unaffected. Injected at build time by
// scripts/patch-sync-settings.mjs (kr-desktop-app repo).

import { useCallback, useEffect, useState } from "react";

${FORM_HOOK}
export default function DesktopSyncCard() {
  const sync = useDesktopSync();
  if (!sync.settings) return null;
  return (
    <section className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl">
      <h2 className="mb-3 text-[15px] font-semibold tracking-tight text-ink">
        Server Sync
      </h2>
${FORM_JSX("sync")}
    </section>
  );
}
`;

const FOOTER_COMPONENT = `// Desktop app only (KKR Desktop POS shell): Server Sync entry in
// the sidebar footer. Owner access rule (Nov 28): cashier, owner
// and manager must ALL reach the sync setting — the Settings page
// is role-gated away from cashiers, so this footer entry (opening
// the same controls in a modal) is the cashier's door. Supervisor
// included; waiter/section/rider never see it. Renders nothing in
// a normal browser — window.__TAURI__ exists only inside the
// desktop app, so the live web POS is unaffected. Injected at
// build time by scripts/patch-sync-settings.mjs (kr-desktop-app
// repo).
${FORM_HOOK}
function DesktopSyncFooter({ role }: { role: string }) {
  const sync = useDesktopSync();
  const [show, setShow] = useState(false);
  const allowed = ["owner", "supervisor", "manager", "cashier"].includes(
    (role || "").toLowerCase(),
  );
  const s = sync.settings;
  if (!allowed || !s) return null;
  const st = desktopSyncStatusText(sync.status);
  const targetLabel = s.target === "live" ? "Live" : "Staging";
  return (
    <>
      <button
        type="button"
        onClick={() => setShow(true)}
        title="Server Sync"
        aria-label="Server Sync"
        className="shell-navlink flex w-full min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
      >
        <IconRefresh className="h-5 w-5 shrink-0" />
        <span className="shell-navlabel">Sync</span>
        <span className={"shell-navlabel ml-auto text-xs font-bold " + st.cls}>
          {st.text}
        </span>
      </button>
      <p className="shell-navlabel px-3 text-xs text-faint">
        {s.enabled ? "Sync: On · " + targetLabel : "Sync: Off"}
        {" · Last synced: " + desktopSyncLastSynced(s.lastSynced)}
      </p>
      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Server Sync"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
            <h2 className="mb-3 text-lg font-bold text-ink">Server Sync</h2>
${FORM_JSX("sync")}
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

`;

const SHELL_DEF_ANCHOR = `export default function AppShell({`;
const SHELL_USE_ANCHOR = `          <DesktopVersionUpdate canUpdate={true} />`;
const SHELL_USE_NEW = `          <DesktopVersionUpdate canUpdate={true} />
          <DesktopSyncFooter role={me?.role ?? ""} />`;

const SETTINGS_IMPORT_ANCHOR = `import DesktopQrCard from "./DesktopQrCard";`;
const SETTINGS_IMPORT_NEW = `import DesktopQrCard from "./DesktopQrCard";
import DesktopSyncCard from "./DesktopSyncCard";`;
const SETTINGS_USE_ANCHOR = `      <DesktopQrCard />`;
const SETTINGS_USE_NEW = `      <DesktopQrCard />
      <DesktopSyncCard />`;

function read(file) {
  try {
    // Normalize CRLF -> LF first (Windows runner / build PC clone
    // with autocrlf on — the v0.1.22 lesson).
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch (e) {
    console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
    process.exit(1);
  }
}

function count(src, anchor) {
  return src.split(anchor).length - 1;
}

let shell = read(shellFile);
let settings = read(settingsFile);

const shellDone = shell.includes("DesktopSyncFooter");
const settingsDone = settings.includes("DesktopSyncCard");
const cardExists = existsSync(cardFile);
const cardDone = cardExists && read(cardFile).includes("DesktopSyncCard");

if (shellDone && settingsDone && cardDone) {
  console.log("Sync patches already present — skipped.");
  process.exit(0);
}
if (cardExists && !cardDone) {
  console.error(
    `PATCH FAILED: ${cardFile} exists but is not ours. Upstream changed — review manually.`,
  );
  process.exit(1);
}

// Validate every anchor before writing anything.
const checks = [];
if (!shellDone) {
  checks.push(["AppShell definition anchor", shell, SHELL_DEF_ANCHOR]);
  checks.push(["AppShell usage anchor", shell, SHELL_USE_ANCHOR]);
}
if (!settingsDone) {
  checks.push(["Settings import anchor", settings, SETTINGS_IMPORT_ANCHOR]);
  checks.push(["Settings usage anchor", settings, SETTINGS_USE_ANCHOR]);
}
for (const [name, src, anchor] of checks) {
  const n = count(src, anchor);
  if (n !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Did patch-version-update.mjs and patch-qr-pairing.mjs run first? Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

if (!shellDone) {
  shell = shell.replace(SHELL_DEF_ANCHOR, FOOTER_COMPONENT + SHELL_DEF_ANCHOR);
  shell = shell.replace(SHELL_USE_ANCHOR, SHELL_USE_NEW);
  writeFileSync(shellFile, shell);
  console.log("DesktopSyncFooter patched into AppShell.");
}
if (!settingsDone) {
  settings = settings.replace(SETTINGS_IMPORT_ANCHOR, SETTINGS_IMPORT_NEW);
  settings = settings.replace(SETTINGS_USE_ANCHOR, SETTINGS_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("DesktopSyncCard wired into Settings page.");
}
if (!cardDone) {
  writeFileSync(cardFile, CARD_FILE);
  console.log("DesktopSyncCard.tsx written.");
}
console.log("Sync patches done.");
