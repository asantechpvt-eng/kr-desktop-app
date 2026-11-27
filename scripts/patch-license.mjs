// Desktop-only license patches (owner, Nov 27 evening): the
// activation key flow inside the POS.
//
// 1. AppShell.tsx gets DesktopLicenseGate: after login, when the
//    trial has ended and no valid monthly key is active, it renders
//    the "Activate key" page over EVERYTHING (fixed, full-screen) —
//    no page is reachable until a valid key is entered. It re-checks
//    every 60 s so a key expiring mid-session locks at once.
// 2. Settings gets DesktopLicenseCard (new file + import/render in
//    settings/page.tsx): license status, machine code, and the key
//    Update option for monthly renewal.
//
// Both render nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Applied ONLY to desktop builds; live itself is never patched.
//
// Usage: node scripts/patch-license.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const shellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
const settingsFile = join(posRepo, "apps", "app", "app", "settings", "page.tsx");
const cardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopLicenseCard.tsx");

const GATE_COMPONENT = `// Desktop app only (KKR Desktop POS shell): the activation lock.
// After login, when the trial has ended and no valid monthly key
// is active, this renders the "Activate key" page over EVERYTHING
// (fixed, full-screen) — no page is reachable until a valid key
// is entered. Renewal also lives in Settings (DesktopLicenseCard).
// Renders nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Injected at build time by scripts/patch-license.mjs
// (kr-desktop-app repo).
type DesktopLicenseInfo = {
  status: "trial" | "active" | "locked";
  machine_code: string;
  serial: number;
  expires: number;
  trial_days_left: number;
};

function DesktopLicenseGate() {
  const [info, setInfo] = useState<DesktopLicenseInfo | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    try {
      const raw: string = await t.core.invoke("get_license_info");
      setInfo(JSON.parse(raw) as DesktopLicenseInfo);
    } catch {
      // Shell unreachable — never block the till on a check failure.
    }
  }, []);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 60000);
    return () => clearInterval(id);
  }, [refresh]);
  if (!info || info.status !== "locked") return null;
  const onActivate = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy || !key.trim()) return;
    setBusy(true);
    setError("");
    try {
      const raw: string = await t.core.invoke("activate_license", { key });
      setInfo(JSON.parse(raw) as DesktopLicenseInfo);
      setKey("");
    } catch {
      setError("Invalid license key. Please check and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-panel p-4">
      <div className="w-full max-w-md rounded-2xl border border-line bg-raised/40 p-6 text-center shadow-xl">
        <h1 className="text-xl font-bold tracking-tight text-ink">
          Activate key
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your license has expired. Send this machine code to AsanTech
          to get your key, then enter it below.
        </p>
        {info.expires > 0 && (
          <p className="mt-2 text-sm font-medium text-red-400">
            Expired on{" "}
            {new Date(info.expires * 1000).toLocaleDateString("en-PK", {
              day: "numeric",
              month: "short",
              year: "numeric",
            })}{" "}
            — 0 days left
          </p>
        )}
        <p className="mt-4 text-sm text-muted">
          Machine code:{" "}
          <span className="font-bold text-ink">{info.machine_code}</span>
        </p>
        <input
          type="text"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          className="mt-4 w-full rounded-lg border border-line bg-panel px-3 py-2.5 text-center text-sm tracking-widest text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
        />
        <button
          type="button"
          onClick={() => void onActivate()}
          disabled={busy || !key.trim()}
          className="bg-grad-primary mt-3 w-full rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
        >
          Activate
        </button>
        {error && (
          <p className="mt-3 text-sm font-medium text-red-400">{error}</p>
        )}
      </div>
    </div>
  );
}

`;

const CARD_FILE = `"use client";

// Desktop app only (KKR Desktop POS shell): the License card in
// Settings — status (trial / active / expired), machine code, and
// the monthly key Update option. Renders nothing in a normal
// browser — window.__TAURI__ exists only inside the desktop app,
// so the live web POS is unaffected. Injected at build time by
// scripts/patch-license.mjs (kr-desktop-app repo).

import { useCallback, useEffect, useState } from "react";

type DesktopLicenseInfo = {
  status: "trial" | "active" | "locked";
  machine_code: string;
  serial: number;
  expires: number;
  trial_days_left: number;
};

function fmtDate(unix: number): string {
  const d = new Date(unix * 1000);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString("en-PK", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

export default function DesktopLicenseCard() {
  const [info, setInfo] = useState<DesktopLicenseInfo | null>(null);
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    try {
      const raw: string = await t.core.invoke("get_license_info");
      setInfo(JSON.parse(raw) as DesktopLicenseInfo);
    } catch {
      // Shell unreachable — stay hidden rather than showing a
      // broken card.
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  if (!info) return null;
  const onUpdate = async () => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy || !key.trim()) return;
    setBusy(true);
    setMsg("");
    try {
      const raw: string = await t.core.invoke("activate_license", { key });
      const next = JSON.parse(raw) as DesktopLicenseInfo;
      setInfo(next);
      setKey("");
      setMsg("License updated — valid until " + fmtDate(next.expires) + ".");
    } catch {
      setMsg("Invalid license key. Please check and try again.");
    } finally {
      setBusy(false);
    }
  };
  const daysLeft =
    info.status === "trial"
      ? info.trial_days_left
      : info.status === "active"
        ? Math.max(0, Math.ceil((info.expires * 1000 - Date.now()) / 86400000))
        : 0;
  const statusText =
    info.status === "trial"
      ? "Trial — " + daysLeft + " days left"
      : info.status === "active"
        ? "Active — key #" +
          info.serial +
          ", " +
          daysLeft +
          " days left (valid until " +
          fmtDate(info.expires) +
          ")"
        : "Expired — enter a new key to continue";
  return (
    <section className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl">
      <h2 className="text-[15px] font-semibold tracking-tight text-ink">
        License
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-muted">{statusText}</p>
      <p className="mt-1 text-sm text-muted">
        Machine code:{" "}
        <span className="font-bold text-ink">{info.machine_code}</span>
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          className="min-w-56 flex-1 rounded-lg border border-line bg-panel px-3 py-2.5 text-center text-sm tracking-widest text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500/60"
        />
        <button
          type="button"
          onClick={() => void onUpdate()}
          disabled={busy || !key.trim()}
          className="bg-grad-primary rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
        >
          Update
        </button>
      </div>
      {msg && <p className="mt-2 text-sm font-medium text-muted">{msg}</p>}
      <p className="mt-3 text-xs leading-relaxed text-faint">
        Each key is valid for 30 days. Send the machine code to
        AsanTech to get your key.
      </p>
    </section>
  );
}
`;

const SHELL_DEF_ANCHOR = `export default function AppShell({`;
const SHELL_USE_ANCHOR = `    >
      {/* ---------- sidebar (desktop;`;
const SHELL_USE_NEW = `    >
      <DesktopLicenseGate />
      {/* ---------- sidebar (desktop;`;

const SETTINGS_IMPORT_ANCHOR = `import StockReasonsCard from "./StockReasonsCard";`;
const SETTINGS_IMPORT_NEW = `import StockReasonsCard from "./StockReasonsCard";
import DesktopLicenseCard from "./DesktopLicenseCard";`;
const SETTINGS_USE_ANCHOR = `      <SubscriptionCard />`;
const SETTINGS_USE_NEW = `      <SubscriptionCard />
      <DesktopLicenseCard />`;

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

const shellDone = shell.includes("DesktopLicenseGate");
const settingsDone = settings.includes("DesktopLicenseCard");
const cardExists = existsSync(cardFile);
const cardDone = cardExists && read(cardFile).includes("DesktopLicenseCard");

if (shellDone && settingsDone && cardDone) {
  console.log("License patches already present — skipped.");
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
      `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

if (!shellDone) {
  shell = shell.replace(SHELL_DEF_ANCHOR, GATE_COMPONENT + SHELL_DEF_ANCHOR);
  shell = shell.replace(SHELL_USE_ANCHOR, SHELL_USE_NEW);
  writeFileSync(shellFile, shell);
  console.log("DesktopLicenseGate patched into AppShell.");
}
if (!settingsDone) {
  settings = settings.replace(SETTINGS_IMPORT_ANCHOR, SETTINGS_IMPORT_NEW);
  settings = settings.replace(SETTINGS_USE_ANCHOR, SETTINGS_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("DesktopLicenseCard wired into Settings page.");
}
if (!cardDone) {
  writeFileSync(cardFile, CARD_FILE);
  console.log("DesktopLicenseCard.tsx written.");
}
console.log("License patches done.");
