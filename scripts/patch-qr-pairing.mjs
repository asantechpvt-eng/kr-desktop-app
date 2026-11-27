// Desktop-only QR pairing patch (owner, Nov 28: mobiles/tablets
// must NOT type the till PC address — the desktop app shows a QR
// code, the mobile app scans it and connects automatically).
//
// Settings gets DesktopQrCard (new file + import/render in
// settings/page.tsx, right after the DesktopLicenseCard the
// license patch adds): it asks the shell for the till address
// (get_till_address -> "http://<lan-ip>:3000") and renders it as a
// QR code. The tablet app scans the QR and connects — no typing.
//
// Renders nothing in a normal browser — window.__TAURI__ exists
// only inside the desktop app, so the live web POS is unaffected.
// Applied ONLY to desktop builds; live itself is never patched.
// Must run AFTER scripts/patch-license.mjs (anchors on its lines).
//
// Usage: node scripts/patch-qr-pairing.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const settingsFile = join(posRepo, "apps", "app", "app", "settings", "page.tsx");
const cardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopQrCard.tsx");

const CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): tablet pairing QR.
// Shows this till PC's address as a QR code — the tablet/mobile
// app scans it and connects automatically (owner, Nov 28: no
// manual address typing). Renders nothing in a normal browser —
// window.__TAURI__ exists only inside the desktop app, so the
// live web POS is unaffected. Injected at build time by
// scripts/patch-qr-pairing.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";
import QRCode from "qrcode";

export default function DesktopQrCard() {
  const [address, setAddress] = useState("");
  const [qr, setQr] = useState("");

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

  if (!address) return null;

  return (
    <div className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl">
      <h2 className="mb-1 text-base font-bold text-ink">Tablet Connect (QR)</h2>
      <p className="mb-3 text-sm text-muted">
        Tablet app mein "QR Scan karein" dabayein aur ye QR scan karein —
        tablet khud connect ho jayegi.
      </p>
      {qr && (
        <div className="mb-3 flex justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qr}
            alt="Till connect QR"
            className="h-[260px] w-[260px] rounded-lg bg-white p-2"
          />
        </div>
      )}
      <p className="text-center text-sm font-semibold text-ink">{address}</p>
    </div>
  );
}
`;

const IMPORT_ANCHOR = `import DesktopLicenseCard from "./DesktopLicenseCard";`;
const IMPORT_NEW = `import DesktopLicenseCard from "./DesktopLicenseCard";
import DesktopQrCard from "./DesktopQrCard";`;
const USE_ANCHOR = `      <DesktopLicenseCard />`;
const USE_NEW = `      <DesktopLicenseCard />
      <DesktopQrCard />`;

function read(file) {
  try {
    // Normalize CRLF -> LF first (Windows runner / build PC clone).
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const settings = read(settingsFile);
if (settings === null) {
  console.error(`Cannot read ${settingsFile}`);
  process.exit(1);
}

const settingsDone = settings.includes("DesktopQrCard");
const cardExists = existsSync(cardFile);
const cardDone = cardExists && read(cardFile).includes("DesktopQrCard");
if (cardExists && !cardDone) {
  console.error("DesktopQrCard.tsx exists but is not ours — refusing to overwrite.");
  process.exit(1);
}

if (!settingsDone) {
  if (count(settings, IMPORT_ANCHOR) !== 1 || count(settings, USE_ANCHOR) !== 1) {
    console.error(
      "Settings anchors not found exactly once — did patch-license.mjs run first? Upstream changed; failing loudly.",
    );
    process.exit(1);
  }
  writeFileSync(
    settingsFile,
    settings.replace(IMPORT_ANCHOR, IMPORT_NEW).replace(USE_ANCHOR, USE_NEW),
  );
  console.log("DesktopQrCard wired into Settings page.");
} else {
  console.log("Settings page already has DesktopQrCard — skipped.");
}

if (!cardDone) {
  writeFileSync(cardFile, CARD);
  console.log("DesktopQrCard.tsx written.");
} else {
  console.log("DesktopQrCard.tsx already present — skipped.");
}

console.log("QR pairing patch done.");
