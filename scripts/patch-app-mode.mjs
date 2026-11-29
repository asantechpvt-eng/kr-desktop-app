// Desktop-only app-mode patch (owner, Nov 30 2026): the second PC
// (client mode) works on the TILL PC's data — manager Maroof logs
// in there, adds stock, and the cashier's sales on the till minus
// that same stock. One database (the till's); the second PC runs
// no local database at all (shell: app-mode.json).
//
// 1. Settings gets DesktopAppModeCard (new file + import/render in
//    settings/page.tsx, right after the DesktopSyncCard the sync
//    patch adds): shows whether THIS PC is the Till PC or a second
//    PC connected to the till, and switches between the two (the
//    shell restarts into the new mode).
// 2. The Server Sync surfaces (Settings card + sidebar footer
//    entry) render nothing in client mode — sync is the till PC's
//    job; a second PC has no local database to copy from. The
//    shell also refuses the sync commands in client mode.
//
// All render nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Applied ONLY to desktop builds; live itself is never patched.
// Must run AFTER scripts/patch-sync-settings.mjs (anchors on its
// lines).
//
// Usage: node scripts/patch-app-mode.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const shellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
const settingsFile = join(posRepo, "apps", "app", "app", "settings", "page.tsx");
const syncCardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopSyncCard.tsx");
const cardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopAppModeCard.tsx");

const CARD_FILE = `"use client";

// Desktop app only (KKR Desktop POS shell): "This PC" card in
// Settings — is this computer the Till PC (its own database) or a
// second PC connected to the Till PC (owner, Nov 30 2026: manager
// Maroof's PC adds stock into the SAME data the till sells from —
// one database, the till's). Switching saves the mode in the
// shell (app-mode.json) and restarts the app into it. Renders
// nothing in a normal browser — window.__TAURI__ exists only
// inside the desktop app, so the live web POS is unaffected.
// Injected at build time by scripts/patch-app-mode.mjs
// (kr-desktop-app repo).

import { useEffect, useState } from "react";

type DesktopAppMode = {
  mode: "till" | "client";
  till_host: string;
  till_port: number;
  till_install_id: string;
  fresh: boolean;
  configured: boolean;
};

export default function DesktopAppModeCard() {
  const [info, setInfo] = useState<DesktopAppMode | null>(null);
  const [confirm, setConfirm] = useState<"" | "client" | "till">("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    t.core
      .invoke("get_app_mode")
      .then((raw: string) => {
        if (alive) setInfo(JSON.parse(raw) as DesktopAppMode);
      })
      .catch(() => {
        // Not in the desktop shell — render nothing.
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!info) return null;

  const switchMode = async (mode: "till" | "client") => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke || busy) return;
    setBusy(true);
    try {
      await t.core.invoke("set_app_mode", { mode, restart: true });
    } catch {
      setBusy(false);
    }
  };

  const isClient = info.mode === "client";

  return (
    <section className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl">
      <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
        This PC
      </h2>
      {isClient ? (
        <p className="mb-3 text-sm leading-relaxed text-muted">
          This PC is a <span className="font-semibold text-ink">second PC</span>,
          connected to the Till PC
          {info.till_host ? (
            <>
              {" "}
              (<span className="font-semibold text-ink">{info.till_host}</span>)
            </>
          ) : null}
          . All work happens on the Till PC&apos;s data — stock added here and
          sales on the till share one database.
        </p>
      ) : (
        <p className="mb-3 text-sm leading-relaxed text-muted">
          This PC is the <span className="font-semibold text-ink">Till PC</span> —
          the POS database lives on this computer and tablets connect here.
        </p>
      )}
      {confirm === "" && (
        <div className="flex flex-wrap gap-2">
          {isClient ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void switchMode("client")}
                className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
              >
                Change Till PC
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm("till")}
                className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
              >
                Make this PC the Till PC
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm("client")}
              className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
            >
              Use this PC as a second PC
            </button>
          )}
        </div>
      )}
      {confirm === "client" && (
        <div>
          <p className="mb-3 text-sm leading-relaxed text-muted">
            This PC will stop using its own database and work on the Till
            PC&apos;s data instead. The app will restart and ask you to connect
            to the Till PC.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void switchMode("client")}
              className="bg-grad-primary rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
            >
              {busy ? "Restarting…" : "Yes, switch"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm("")}
              className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {confirm === "till" && (
        <div>
          <p className="mb-3 text-sm leading-relaxed text-muted">
            This PC will start its own database. Data on the Till PC will not
            come here. The app will restart.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void switchMode("till")}
              className="bg-grad-primary rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
            >
              {busy ? "Restarting…" : "Yes, switch"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm("")}
              className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
`;

const SETTINGS_IMPORT_ANCHOR = `import DesktopSyncCard from "./DesktopSyncCard";`;
const SETTINGS_IMPORT_NEW = `import DesktopSyncCard from "./DesktopSyncCard";
import DesktopAppModeCard from "./DesktopAppModeCard";`;
const SETTINGS_USE_ANCHOR = `      <DesktopSyncCard />`;
const SETTINGS_USE_NEW = `      <DesktopSyncCard />
      <DesktopAppModeCard />`;

// Server Sync card + sidebar footer entry: hidden in client mode
// (second PC has no local database — the till PC syncs).
const CLIENT_GUARD_HOOK = `
  const [desktopClientMode, setDesktopClientMode] = useState(false);
  useEffect(() => {
    const t = (window as unknown as { __TAURI__?: any }).__TAURI__;
    if (!t?.core?.invoke) return;
    t.core
      .invoke("get_app_mode")
      .then((raw: string) => {
        try {
          if (JSON.parse(raw).mode === "client") setDesktopClientMode(true);
        } catch {}
      })
      .catch(() => {});
  }, []);`;

const SYNC_CARD_ANCHOR = `export default function DesktopSyncCard() {
  const sync = useDesktopSync();
  if (!sync.settings) return null;`;
const SYNC_CARD_NEW = `export default function DesktopSyncCard() {
  const sync = useDesktopSync();${CLIENT_GUARD_HOOK}
  if (desktopClientMode || !sync.settings) return null;`;

const SYNC_FOOTER_ANCHOR = `function DesktopSyncFooter({ role }: { role: string }) {
  const sync = useDesktopSync();`;
const SYNC_FOOTER_NEW = `function DesktopSyncFooter({ role }: { role: string }) {
  const sync = useDesktopSync();${CLIENT_GUARD_HOOK}`;
const SYNC_FOOTER_GATE_ANCHOR = `  if (!allowed || !s) return null;`;
const SYNC_FOOTER_GATE_NEW = `  if (!allowed || !s || desktopClientMode) return null;`;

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
let syncCard = read(syncCardFile);

const settingsDone = settings.includes("DesktopAppModeCard");
const cardExists = existsSync(cardFile);
const cardDone = cardExists && read(cardFile).includes("DesktopAppModeCard");
const syncCardDone = syncCard.includes("desktopClientMode");
const footerDone = shell.includes("desktopClientMode");

if (settingsDone && cardDone && syncCardDone && footerDone) {
  console.log("App-mode patches already present — skipped.");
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
if (!settingsDone) {
  checks.push(["Settings import anchor", settings, SETTINGS_IMPORT_ANCHOR]);
  checks.push(["Settings usage anchor", settings, SETTINGS_USE_ANCHOR]);
}
if (!syncCardDone) {
  checks.push(["DesktopSyncCard anchor", syncCard, SYNC_CARD_ANCHOR]);
}
if (!footerDone) {
  checks.push(["DesktopSyncFooter anchor", shell, SYNC_FOOTER_ANCHOR]);
  checks.push(["DesktopSyncFooter gate anchor", shell, SYNC_FOOTER_GATE_ANCHOR]);
}
for (const [name, src, anchor] of checks) {
  const n = count(src, anchor);
  if (n !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Did patch-sync-settings.mjs run first? Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

if (!settingsDone) {
  settings = settings.replace(SETTINGS_IMPORT_ANCHOR, SETTINGS_IMPORT_NEW);
  settings = settings.replace(SETTINGS_USE_ANCHOR, SETTINGS_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("DesktopAppModeCard wired into Settings page.");
}
if (!cardDone) {
  writeFileSync(cardFile, CARD_FILE);
  console.log("DesktopAppModeCard.tsx written.");
}
if (!syncCardDone) {
  syncCard = syncCard.replace(SYNC_CARD_ANCHOR, SYNC_CARD_NEW);
  writeFileSync(syncCardFile, syncCard);
  console.log("DesktopSyncCard hidden in client mode.");
}
if (!footerDone) {
  shell = shell.replace(SYNC_FOOTER_ANCHOR, SYNC_FOOTER_NEW);
  shell = shell.replace(SYNC_FOOTER_GATE_ANCHOR, SYNC_FOOTER_GATE_NEW);
  writeFileSync(shellFile, shell);
  console.log("DesktopSyncFooter hidden in client mode.");
}
console.log("App-mode patches done.");
