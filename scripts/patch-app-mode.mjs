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
// 3. The sign-in screen gets DesktopConnectTill (new file +
//    import/render in login/page.tsx, owner Nov 30 ~05:27: the
//    CASHIER must be able to connect the second PC — one click,
//    no manager sign-in): pre-login "Connect to Till PC" → the
//    till is found by itself (same LAN discovery as the tablets;
//    this PC's own address is never offered) → Connect → the
//    shell restarts into client mode and lands on the till's
//    sign-in. In client mode it shows the connected till + a
//    Change link. Manual address entry stays as the fallback.
// 4. The "This PC" card also renders on the /data-reset page
//    (same owner order): the cashier cannot open Settings, and
//    /data-reset is the cashier-reachable desktop-tools page
//    (Data Reset + Backup + Month Closing already live there) —
//    so the cashier account can see and use the mode switch too.
//    Owner/manager keep the Settings card exactly as before.
//
// All render nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Applied ONLY to desktop builds; live itself is never patched.
// Must run AFTER scripts/patch-sync-settings.mjs (anchors on its
// lines) and AFTER scripts/patch-data-reset.mjs (creates the
// /data-reset page this patch anchors on).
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
const loginFile = join(posRepo, "apps", "app", "app", "login", "page.tsx");
const connectFile = join(posRepo, "apps", "app", "app", "login", "DesktopConnectTill.tsx");
const dataResetFile = join(posRepo, "apps", "app", "app", "data-reset", "page.tsx");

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

const CONNECT_FILE = `"use client";

// Desktop app only (KKR Desktop POS shell): "Connect to Till PC"
// on the sign-in screen (owner, Nov 30 2026: the CASHIER must be
// able to connect the second PC — one click, no manager
// sign-in). Tap → the Till PC is found by itself (the same LAN
// discovery the tablets use) → Connect → the shell restarts the
// app connected to the Till PC and lands on its sign-in screen.
// This PC's own address is never offered as a "till" — in till
// mode the discovery would otherwise find this very PC. In
// client mode this shows the connected till + a Change link.
// Renders nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is
// unaffected. Injected at build time by
// scripts/patch-app-mode.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";

type DesktopAppMode = {
  mode: "till" | "client";
  till_host: string;
  till_port: number;
  till_install_id: string;
  fresh: boolean;
  configured: boolean;
};

type FoundTill = { host: string; port: number; install_id: string };

function tauri() {
  return (window as unknown as { __TAURI__?: any }).__TAURI__;
}

function hostOf(address: string): string {
  return address
    .trim()
    .replace(/^https?:\\/\\//, "")
    .split("/")[0]
    .split(":")[0]
    .trim();
}

export default function DesktopConnectTill() {
  const [info, setInfo] = useState<DesktopAppMode | null>(null);
  const [ownHost, setOwnHost] = useState("");
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [tills, setTills] = useState<FoundTill[]>([]);
  const [searched, setSearched] = useState(false);
  const [manual, setManual] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    const t = tauri();
    if (!t?.core?.invoke) return;
    t.core
      .invoke("get_app_mode")
      .then((raw: string) => {
        if (!alive) return;
        const m = JSON.parse(raw) as DesktopAppMode;
        setInfo(m);
        if (m.mode === "till") {
          // This PC's own LAN address — discovery must never
          // offer this PC as its own "till".
          t.core
            .invoke("get_till_address")
            .then((addr: string) => {
              if (alive) setOwnHost(hostOf(addr));
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        // Not in the desktop shell — render nothing.
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!info) return null;

  const isClient = info.mode === "client";

  const discover = async () => {
    const t = tauri();
    if (!t?.core?.invoke || searching) return;
    setSearching(true);
    setError("");
    try {
      const raw = await t.core.invoke("discover_tills");
      let found: FoundTill[] = [];
      try {
        found = JSON.parse(raw) as FoundTill[];
      } catch {
        found = [];
      }
      setTills(
        found.filter(
          (f) =>
            f.host &&
            f.host !== "127.0.0.1" &&
            (!ownHost || f.host !== ownHost),
        ),
      );
    } catch {
      setTills([]);
    } finally {
      setSearching(false);
      setSearched(true);
    }
  };

  const openPanel = () => {
    setOpen(true);
    void discover();
  };

  const connect = async (till: FoundTill) => {
    const t = tauri();
    if (!t?.core?.invoke || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await t.core.invoke("check_till_connection", {
        host: till.host,
        port: till.port,
      });
      if (r !== "ok") {
        setError(
          "Could not reach that Till PC — make sure it is on and both PCs are on the same Wi-Fi / network.",
        );
        setBusy(false);
        return;
      }
      await t.core.invoke("set_app_mode", {
        mode: "client",
        tillHost: till.host,
        tillPort: till.port,
        tillInstallId: till.install_id || "",
        restart: true,
      });
      // The shell restarts the app into client mode — this
      // screen is replaced by the connecting screen.
    } catch {
      setError("Could not connect — please try again.");
      setBusy(false);
    }
  };

  const connectManual = async () => {
    const t = tauri();
    const raw = manual.trim();
    if (!t?.core?.invoke || busy) return;
    if (!raw) {
      setError("Type the Till PC's address first.");
      return;
    }
    const h = hostOf(raw);
    if (h === "127.0.0.1" || (ownHost && h === ownHost)) {
      setError("That is this PC's own address — type the Till PC's address.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await t.core.invoke("check_till_connection", { host: raw });
      if (r !== "ok") {
        setError(
          "No Till PC answered at that address — check the address, the Till PC is on, and both PCs are on the same Wi-Fi / network.",
        );
        setBusy(false);
        return;
      }
      await t.core.invoke("set_app_mode", {
        mode: "client",
        tillHost: raw,
        restart: true,
      });
    } catch {
      setError("Could not connect — please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 text-center">
      {!open ? (
        isClient ? (
          <p className="text-xs text-faint">
            Connected to Till PC
            {info.till_host ? (
              <>
                {" "}
                (<span className="font-semibold text-muted">{info.till_host}</span>)
              </>
            ) : null}{" "}
            ·{" "}
            <button
              type="button"
              onClick={openPanel}
              className="font-semibold text-emerald-400 underline-offset-2 hover:underline"
            >
              Change Till PC
            </button>
          </p>
        ) : (
          <>
            <button
              type="button"
              onClick={openPanel}
              className="rounded-xl border border-line bg-panel px-5 py-2.5 text-sm font-semibold text-ink shadow transition hover:border-line2"
            >
              Connect to Till PC
            </button>
            <p className="mt-2 text-xs text-faint">
              Second PC? Connect this PC to the Till PC — no sign-in needed.
            </p>
          </>
        )
      ) : (
        <section className="panel-sheen rounded-3xl border border-line bg-panel p-5 text-left shadow-2xl">
          <h2 className="text-base font-bold tracking-tight text-ink">
            Connect to Till PC
          </h2>
          {!isClient && (
            <p className="mt-1 text-sm text-muted">
              This PC will stop using its own database and work on the Till
              PC&apos;s data instead. The app will restart.
            </p>
          )}
          <p className="mt-3 text-sm text-muted">
            {searching
              ? "Looking for the Till PC…"
              : tills.length > 0
                ? "Till PC found — connect:"
                : searched
                  ? "No Till PC found — make sure the Till PC is on and both PCs are on the same Wi-Fi / network, then search again, or type its address below."
                  : "Looking for the Till PC…"}
          </p>
          {tills.map((till) => (
            <div
              key={\`\${till.host}:\${till.port}\`}
              className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-line bg-inset px-3.5 py-2.5"
            >
              <span className="text-sm font-semibold text-ink">
                Till PC — {till.host}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void connect(till)}
                className="rounded-lg bg-grad-primary px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
              >
                {busy ? "Connecting…" : "Connect"}
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={searching || busy}
            onClick={() => void discover()}
            className="mt-3 rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink transition hover:border-line2 disabled:opacity-50"
          >
            Search again
          </button>
          <p className="mt-4 text-sm text-muted">
            Or type the Till PC&apos;s address (shown under the QR in the Till
            PC&apos;s Settings):
          </p>
          <input
            type="text"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="192.168.1.5"
            autoComplete="off"
            className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink placeholder:text-faint outline-none transition hover:border-line2 focus:ring-2"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void connectManual()}
            className="mt-2 rounded-lg bg-grad-primary px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50"
          >
            {busy ? "Connecting…" : "Connect"}
          </button>
          {error && (
            <p className="mt-3 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
              {error}
            </p>
          )}
          <div className="mt-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => setOpen(false)}
              className="text-sm font-semibold text-muted underline-offset-2 hover:underline disabled:opacity-50"
            >
              Close
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
`;

const SETTINGS_IMPORT_ANCHOR = `import DesktopSyncCard from "./DesktopSyncCard";`;
const SETTINGS_IMPORT_NEW = `import DesktopSyncCard from "./DesktopSyncCard";
import DesktopAppModeCard from "./DesktopAppModeCard";`;
const SETTINGS_USE_ANCHOR = `      <DesktopSyncCard />`;
const SETTINGS_USE_NEW = `      <DesktopSyncCard />
      <DesktopAppModeCard />`;

const LOGIN_IMPORT_ANCHOR = `import { BrandLockup } from "../components/icons";`;
const LOGIN_IMPORT_NEW = `import { BrandLockup } from "../components/icons";
import DesktopConnectTill from "./DesktopConnectTill";`;
const LOGIN_RENDER_ANCHOR = `        <p className="mt-5 text-center text-xs text-faint">
          AsanTech POS — sell, serve and reconcile from one place.
        </p>`;
const LOGIN_RENDER_NEW = `        <p className="mt-5 text-center text-xs text-faint">
          AsanTech POS — sell, serve and reconcile from one place.
        </p>
        <DesktopConnectTill />`;

const DATARESET_IMPORT_ANCHOR = `import DesktopMonthClosingCard from "../settings/DesktopMonthClosingCard";`;
const DATARESET_IMPORT_NEW = `import DesktopMonthClosingCard from "../settings/DesktopMonthClosingCard";
import DesktopAppModeCard from "../settings/DesktopAppModeCard";`;
const DATARESET_USE_ANCHOR = `      <DesktopMonthClosingCard role={role} />`;
const DATARESET_USE_NEW = `      <DesktopMonthClosingCard role={role} />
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

if (!existsSync(dataResetFile)) {
  console.error(
    `PATCH FAILED: ${dataResetFile} is missing. Did patch-data-reset.mjs run first? Upstream changed — review manually.`,
  );
  process.exit(1);
}

let shell = read(shellFile);
let settings = read(settingsFile);
let syncCard = read(syncCardFile);
let login = read(loginFile);
let dataReset = read(dataResetFile);

const settingsDone = settings.includes("DesktopAppModeCard");
const cardExists = existsSync(cardFile);
const cardDone = cardExists && read(cardFile).includes("DesktopAppModeCard");
const syncCardDone = syncCard.includes("desktopClientMode");
const footerDone = shell.includes("desktopClientMode");
const loginDone = login.includes("DesktopConnectTill");
const connectExists = existsSync(connectFile);
const connectDone = connectExists && read(connectFile).includes("DesktopConnectTill");
const dataResetDone = dataReset.includes("DesktopAppModeCard");

if (
  settingsDone &&
  cardDone &&
  syncCardDone &&
  footerDone &&
  loginDone &&
  connectDone &&
  dataResetDone
) {
  console.log("App-mode patches already present — skipped.");
  process.exit(0);
}
if (cardExists && !cardDone) {
  console.error(
    `PATCH FAILED: ${cardFile} exists but is not ours. Upstream changed — review manually.`,
  );
  process.exit(1);
}
if (connectExists && !connectDone) {
  console.error(
    `PATCH FAILED: ${connectFile} exists but is not ours. Upstream changed — review manually.`,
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
if (!loginDone) {
  checks.push(["Login import anchor", login, LOGIN_IMPORT_ANCHOR]);
  checks.push(["Login render anchor", login, LOGIN_RENDER_ANCHOR]);
}
if (!dataResetDone) {
  checks.push(["DataReset import anchor", dataReset, DATARESET_IMPORT_ANCHOR]);
  checks.push(["DataReset usage anchor", dataReset, DATARESET_USE_ANCHOR]);
}
for (const [name, src, anchor] of checks) {
  const n = count(src, anchor);
  if (n !== 1) {
    console.error(
      `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Did patch-sync-settings.mjs and patch-data-reset.mjs run first? Upstream changed — review manually.`,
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
if (!loginDone) {
  login = login.replace(LOGIN_IMPORT_ANCHOR, LOGIN_IMPORT_NEW);
  login = login.replace(LOGIN_RENDER_ANCHOR, LOGIN_RENDER_NEW);
  writeFileSync(loginFile, login);
  console.log("DesktopConnectTill wired into the sign-in page.");
}
if (!connectDone) {
  writeFileSync(connectFile, CONNECT_FILE);
  console.log("DesktopConnectTill.tsx written.");
}
if (!dataResetDone) {
  dataReset = dataReset.replace(DATARESET_IMPORT_ANCHOR, DATARESET_IMPORT_NEW);
  dataReset = dataReset.replace(DATARESET_USE_ANCHOR, DATARESET_USE_NEW);
  writeFileSync(dataResetFile, dataReset);
  console.log("DesktopAppModeCard wired into the Data Reset page (cashier).");
}
console.log("App-mode patches done.");
