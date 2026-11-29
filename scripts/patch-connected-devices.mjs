// Desktop-only CONNECTED DEVICES with the tablet QR (owner,
// Nov 29 2026 ~19:05 PKT: "qr k sath devices b nzr ayn ye ye
// connect hn" — with the QR, show which devices are
// connected).
//
// Mechanism (simple + robust): waiter tablets and section
// mobiles heartbeat to POST /api/presence while their screens
// are open (every 20 s); the server keeps an in-memory
// registry (the desktop server is one process — a restart
// clears it and devices re-appear within one heartbeat). A
// device shows as connected while its heartbeat is fresh
// (<45 s) and drops off when stale. The list renders beside
// the QR on both surfaces: the cashier-screen big-QR dialog
// (DesktopTillQr) and the Settings Tablet Connect card
// (DesktopQrCard). Labels: account name + device kind + role.
// This replaces the old Local Hub paired-tablets list — same
// information, now with the QR, no Local Hub.
//
// New files written into the POS tree:
//   apps/app/app/api/presence/route.ts
//   apps/app/app/till/DesktopConnectedDevices.tsx
// Edits: DesktopTillQr + DesktopQrCard render the list;
// WaiterApp + MySectionApp heartbeat.
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-connected-devices.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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

// ===========================================================================
// 1. New API route: /api/presence (heartbeat + list).
// ===========================================================================

const ROUTE = `// Desktop (owner, Nov 29 2026): connected-devices presence for
// the tablet-connect QR — "qr k sath devices b nzr ayn ye ye
// connect hn". Waiter tablets and section mobiles heartbeat
// here while their screens are open; the QR surfaces list the
// devices whose heartbeat is fresh. In-memory only (the
// desktop server is one process; a restart clears it and
// devices re-appear within one heartbeat). Display names are
// client-sent (already on the device's own screen) and only
// ever shown inside the same tenant.
import { NextResponse } from "next/server";
import { requireSession, sessionRole, unauthorized } from "@/lib/api";

export const dynamic = "force-dynamic";

interface PresenceEntry {
  name: string;
  role: string;
  device: string;
  lastSeen: number;
}

const FRESH_MS = 45_000;
const registry = new Map<string, PresenceEntry>();

function clean(value: unknown, fallback: string): string {
  const s = typeof value === "string" ? value.trim().slice(0, 60) : "";
  return s || fallback;
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  let body: { name?: unknown; device?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    /* empty body is fine */
  }
  const role = (await sessionRole(session)) ?? "staff";
  const device = clean(body.device, "Device");
  const name = clean(body.name, role);
  registry.set(\`\${session.tenantId}:\${session.userId}:\${device}\`, {
    name,
    role,
    device,
    lastSeen: Date.now(),
  });
  return NextResponse.json({ ok: true });
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const now = Date.now();
  const devices: PresenceEntry[] = [];
  for (const [key, entry] of registry) {
    if (now - entry.lastSeen > FRESH_MS) {
      registry.delete(key);
      continue;
    }
    if (key.startsWith(\`\${session.tenantId}:\`)) devices.push(entry);
  }
  devices.sort((a, b) => a.name.localeCompare(b.name));
  return NextResponse.json({ devices });
}
`;

{
  const file = join(posRepo, "apps", "app", "app", "api", "presence", "route.ts");
  if (existsSync(file)) {
    console.log("presence route already present — skipped.");
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, ROUTE);
    console.log("presence route written.");
  }
}

// ===========================================================================
// 2. New component: DesktopConnectedDevices (the list beside the QR).
// ===========================================================================

const COMPONENT = `"use client";

// Desktop app only (KKR Desktop POS shell): connected devices
// beside the tablet-connect QR (owner, Nov 29 2026 — "qr k
// sath devices b nzr ayn ye ye connect hn"). Polls
// /api/presence every 10 s; a device shows while its
// heartbeat is fresh and drops off when stale. Injected at
// build time by scripts/patch-connected-devices.mjs
// (kr-desktop-app repo).

import { useEffect, useState } from "react";

interface DeviceRow {
  name: string;
  role: string;
  device: string;
  lastSeen: number;
}

export default function DesktopConnectedDevices() {
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/presence", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { devices?: DeviceRow[] };
        if (alive) setDevices(data.devices ?? []);
      } catch {
        /* server restarting — the next poll retries */
      }
    };
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return (
    <div data-desktop-connected-devices="1" className="mt-4 text-left">
      <h3 className="mb-2 text-sm font-bold text-ink">
        Connected devices ({devices.length})
      </h3>
      {devices.length === 0 ? (
        <p className="text-sm text-muted">
          Abhi koi device connect nahi — QR scan karne par device
          yahan nazar aayegi.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {devices.map((d, i) => (
            <li
              key={i}
              className="flex items-center gap-2 rounded-lg border border-line bg-inset px-3 py-2 text-sm"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
              <span className="min-w-0 flex-1 break-words font-semibold text-ink">
                {d.name}
              </span>
              <span className="shrink-0 text-xs text-muted">
                {d.device} · {d.role}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
`;

{
  const file = join(posRepo, "apps", "app", "app", "till", "DesktopConnectedDevices.tsx");
  if (existsSync(file)) {
    console.log("DesktopConnectedDevices already present — skipped.");
  } else {
    writeFileSync(file, COMPONENT);
    console.log("DesktopConnectedDevices written.");
  }
}

// ===========================================================================
// 3. DesktopTillQr — list inside the big-QR dialog.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "DesktopTillQr.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read DesktopTillQr.tsx (${file})`);
  if (src.includes("DesktopConnectedDevices")) {
    console.log("DesktopTillQr already patched — skipped.");
  } else {
    src = applyEdits("DesktopTillQr", src, [
      [
        "devices import",
        `import QRCode from "qrcode";`,
        `import QRCode from "qrcode";
import DesktopConnectedDevices from "./DesktopConnectedDevices";`,
      ],
      [
        "devices list in dialog",
        `            <p className="mt-3 text-sm font-semibold text-ink">{address}</p>`,
        `            <p className="mt-3 text-sm font-semibold text-ink">{address}</p>
            <DesktopConnectedDevices />`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("DesktopTillQr: connected devices in the QR dialog.");
  }
}

// ===========================================================================
// 4. DesktopQrCard — list under the Settings QR.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "settings", "DesktopQrCard.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read DesktopQrCard.tsx (${file})`);
  if (src.includes("DesktopConnectedDevices")) {
    console.log("DesktopQrCard already patched — skipped.");
  } else {
    src = applyEdits("DesktopQrCard", src, [
      [
        "devices import",
        `import QRCode from "qrcode";`,
        `import QRCode from "qrcode";
import DesktopConnectedDevices from "../till/DesktopConnectedDevices";`,
      ],
      [
        "devices list in card",
        `      <p className="text-center text-sm font-semibold text-ink">{address}</p>`,
        `      <p className="text-center text-sm font-semibold text-ink">{address}</p>
      <DesktopConnectedDevices />`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("DesktopQrCard: connected devices under the QR.");
  }
}

// ===========================================================================
// 5. WaiterApp heartbeat.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read WaiterApp.tsx (${file})`);
  if (src.includes("/api/presence")) {
    console.log("WaiterApp heartbeat already patched — skipped.");
  } else {
    src = applyEdits("WaiterApp", src, [
      [
        "presence heartbeat",
        `  const [me, setMe] = useState<{
    name: string;
    role: string;
    tenantName: string;
  } | null>(null);`,
        `  const [me, setMe] = useState<{
    name: string;
    role: string;
    tenantName: string;
  } | null>(null);
  // Desktop (owner, Nov 29 2026): presence heartbeat for the
  // connected-devices list beside the tablet QR — this tablet
  // shows as connected while its screen is open.
  useEffect(() => {
    const beat = () => {
      void apiPost("/api/presence", {
        device: "Waiter tablet",
        name: me?.name ?? undefined,
      }).catch(() => {});
    };
    beat();
    const t = setInterval(beat, 20_000);
    return () => clearInterval(t);
  }, [me?.name]);`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("WaiterApp: presence heartbeat added.");
  }
}

// ===========================================================================
// 6. MySectionApp heartbeat.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read MySectionApp.tsx (${file})`);
  if (src.includes("/api/presence")) {
    console.log("MySectionApp heartbeat already patched — skipped.");
  } else {
    src = applyEdits("MySectionApp", src, [
      [
        "presence heartbeat",
        `  const [busy, setBusy] = useState(false);`,
        `  const [busy, setBusy] = useState(false);
  // Desktop (owner, Nov 29 2026): presence heartbeat for the
  // connected-devices list beside the tablet QR — this mobile
  // shows as connected while its screen is open.
  useEffect(() => {
    const beat = () => {
      void apiPost("/api/presence", {
        device: "Section mobile",
        name: data?.section?.name
          ? \`\${data.section.name} (section)\`
          : undefined,
      }).catch(() => {});
    };
    beat();
    const t = setInterval(beat, 20_000);
    return () => clearInterval(t);
  }, [data?.section?.name]);`,
      ],
    ]);
    writeFileSync(file, src);
    console.log("MySectionApp: presence heartbeat added.");
  }
}

console.log("Connected-devices patch done.");
