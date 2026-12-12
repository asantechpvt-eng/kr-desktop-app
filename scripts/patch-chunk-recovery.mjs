// Desktop-only: chunk-load self-recovery (owner, Dec 12 2026
// evening — after the 2.55 update the till app opened to Next's
// default error boundary: "This page couldn't load — Reload to
// try again, or go back.").
//
// ROOT CAUSE: the service worker serves tenant-app navigations
// stale-while-revalidate (public/sw.js): after an update, the OLD
// worker instantly replays the PREVIOUS build's cached document
// (/login) and revalidates in the background. That stale document
// references the previous build's hashed JS chunks. Chunks that
// happen to sit in the shared static cache resolve; any chunk
// that was never cached (a lazy route/component chunk) is fetched
// from the NEW local server, which no longer has that hash —
// 404 — ChunkLoadError — and with no custom error.tsx in the POS
// tree and no chunk-error handling anywhere, React falls to
// Next's default boundary. Worse, the crash happens before
// InstallPrompt mounts, so the new worker never registers: the
// device cannot heal itself until a human presses Reload (which
// works only because background revalidation meanwhile recorded
// the fresh document into the old pages cache).
//
// PERMANENT FIX — three layers, all invisible to the cashier:
//   1. Pre-paint inline script (root layout, before Next's own
//      scripts): listens for script/link load failures under
//      /_next/static/ and ChunkLoadError rejections. On one, it
//      PROVES fresh HTML is reachable (no-store fetch of the
//      current URL — not SW-intercepted), then drops every
//      asantech-pages-* cache (so the reload navigation goes to
//      the network, not the stale document) and reloads ONCE.
//      Loop guard: sessionStorage timestamp, max one auto-reload
//      per minute. If the server is unreachable it does NOTHING —
//      the cached document and offline boot are preserved.
//   2. app/error.tsx + app/global-error.tsx (the POS tree had
//      neither — the photo is Next's default boundary): a chunk
//      error reaching the boundary triggers the same guarded
//      recovery; any other error shows a plain branded screen
//      with a Reload button instead of Next's default.
//   3. Service worker static handler: a 404 for a /_next/static/
//      chunk is definitive proof the served document belongs to
//      an older build than the server — purge the pages caches
//      so the next navigation (the auto-reload above, or any
//      manual one) fetches fresh HTML. The 404 itself is still
//      returned for the current load; layer 1 does the reload.
//
// Punching-never-stops: recovery only ever fires on a load
// failure that already broke the page; a running till is never
// reloaded mid-service (no controllerchange reload — that rule
// stands), and the guard caps it at one reload per minute.
//
// Usage: node scripts/patch-chunk-recovery.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs LAST (after patch-forms-candela-design).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const libFile = join(appDir, "lib", "chunk-recovery.ts");
const errorFile = join(appDir, "app", "error.tsx");
const globalErrorFile = join(appDir, "app", "global-error.tsx");
const layoutFile = join(appDir, "app", "layout.tsx");
const swFile = join(appDir, "public", "sw.js");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "CHUNK_RECOVERY_INIT_SCRIPT";

// ------------------------------------------------------------------
// Emitted: lib/chunk-recovery.ts
// ------------------------------------------------------------------
const LIB = String.raw`// Chunk-load self-recovery (desktop build, Dec 12 2026 — after an
// update the till opened to "This page couldn't load").
//
// After a desktop update the service worker replays the previous
// build's cached document (stale-while-revalidate); that document
// references the previous build's hashed chunks, and any chunk
// missing from the static cache 404s on the new server — a
// ChunkLoadError before the app (and the new worker's
// registration) can mount. This module is the recovery: prove
// fresh HTML is reachable, drop the stale pages caches, reload
// once. Guarded to one auto-reload per minute so a genuinely
// broken build can never reload-loop; when the server is
// unreachable it does nothing, preserving offline boot.
//
// Three consumers share the guard key + window:
//   - CHUNK_RECOVERY_INIT_SCRIPT, inlined pre-paint by the root
//     layout (entry-chunk failures happen before React mounts, so
//     the listener must exist before Next's scripts run);
//   - app/error.tsx / app/global-error.tsx, for chunk errors
//     that surface as render throws after boot;
//   - recoverFromChunkError() below (the error boundaries' path).

export const CHUNK_RECOVERY_GUARD_KEY = "asantech.chunk-recovery-at";
export const CHUNK_RECOVERY_WINDOW_MS = 60_000;

const CHUNK_ERROR_PATTERN =
  /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Loading CSS chunk/i;

/** True when an error value is a bundler chunk-load failure (the
 *  stale-document-after-update signature), not an app bug. */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const name =
    typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  if (name === "ChunkLoadError") return true;
  const message =
    typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error);
  return CHUNK_ERROR_PATTERN.test(message);
}

/** Loop guard: at most one auto-reload per window. A null last
 *  stamp (first failure this tab session) always allows. */
export function shouldAutoReload(now: number, last: number | null): boolean {
  if (last === null || !Number.isFinite(last) || last <= 0) return true;
  return now - last >= CHUNK_RECOVERY_WINDOW_MS;
}

function lastRecoveryAt(): number | null {
  try {
    const raw = sessionStorage.getItem(CHUNK_RECOVERY_GUARD_KEY);
    if (!raw) return null;
    const at = Number(raw);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** Drop every build's pages cache (never the shared static cache)
 *  so the next navigation fetches the document from the network
 *  instead of replaying the stale one. Best-effort. */
export async function purgePagesCaches(): Promise<void> {
  try {
    if (typeof window === "undefined" || !("caches" in window)) return;
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((n) => n.startsWith("asantech-pages-"))
        .map((n) => caches.delete(n)),
    );
  } catch {
    /* a failed purge must never block the reload */
  }
}

/** The recovery itself. Returns true when a reload was issued.
 *  Order matters: guard first (no loop), then PROVE the server
 *  answers with fresh HTML (a no-store fetch is not intercepted
 *  by the worker's navigation handler) before dropping the
 *  cached document — offline, the cached document is the only
 *  boot path and must survive. */
export async function recoverFromChunkError(): Promise<boolean> {
  try {
    if (typeof window === "undefined") return false;
    if (!shouldAutoReload(Date.now(), lastRecoveryAt())) return false;
    const res = await fetch(window.location.href, {
      cache: "no-store",
      credentials: "same-origin",
    }).catch(() => null);
    if (!res || !res.ok) return false;
    try {
      sessionStorage.setItem(CHUNK_RECOVERY_GUARD_KEY, String(Date.now()));
    } catch {
      /* guard storage unavailable — still reload once */
    }
    await purgePagesCaches();
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/** Pre-paint listener, inlined by the root layout ahead of Next's
 *  scripts. Self-contained (no imports — it must run even when
 *  every chunk fails) and mirrors the logic above: same guard
 *  key, same window, same probe-then-purge-then-reload order. */
export const CHUNK_RECOVERY_INIT_SCRIPT =
  "(function(){var KEY=" +
  JSON.stringify(CHUNK_RECOVERY_GUARD_KEY) +
  ",WIN=" +
  String(CHUNK_RECOVERY_WINDOW_MS) +
  ",busy=false;" +
  "function isChunk(m){return /ChunkLoadError|Loading chunk [\\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Loading CSS chunk/i.test(m||\"\");}" +
  "function recover(){if(busy)return;busy=true;" +
  "try{var last=Number(sessionStorage.getItem(KEY)||0);if(last&&Date.now()-last<WIN)return;}catch(e){}" +
  "fetch(location.href,{cache:\"no-store\",credentials:\"same-origin\"}).then(function(res){" +
  "if(!res||!res.ok)return;" +
  "try{sessionStorage.setItem(KEY,String(Date.now()));}catch(e){}" +
  "var done=function(){location.reload();};" +
  "if(window.caches&&caches.keys){caches.keys().then(function(keys){" +
  "return Promise.all(keys.filter(function(k){return k.indexOf(\"asantech-pages-\")===0;}).map(function(k){return caches.delete(k);}));" +
  "}).then(done,done);}else{done();}" +
  "}).catch(function(){});}" +
  "window.addEventListener(\"error\",function(e){var t=e&&e.target;" +
  "if(t&&(t.tagName===\"SCRIPT\"||t.tagName===\"LINK\")){var src=t.src||t.href||\"\";" +
  "if(src.indexOf(\"/_next/static/\")!==-1){recover();return;}}" +
  "if(e&&isChunk(e.message))recover();},true);" +
  "window.addEventListener(\"unhandledrejection\",function(e){var r=e&&e.reason;" +
  "var msg=r&&(r.message||String(r));" +
  "if(isChunk(msg)||(r&&r.name===\"ChunkLoadError\"))recover();});" +
  "})();";
`;

// ------------------------------------------------------------------
// Emitted: app/error.tsx
// ------------------------------------------------------------------
const ERROR_TSX = String.raw`"use client";

// Route error boundary (desktop build, Dec 12 2026). The POS tree
// shipped no error.tsx, so a chunk-load failure after an update
// showed Next's default "This page couldn't load" boundary with
// no self-healing. A chunk error here triggers the guarded
// auto-recovery (lib/chunk-recovery.ts) — fresh HTML proven,
// stale pages caches dropped, one reload. Anything else shows a
// plain screen with a manual Reload. Inline styles only: the
// failure being handled may be the stylesheet chunk itself.
import { useEffect } from "react";
import { isChunkLoadError, recoverFromChunkError } from "@/lib/chunk-recovery";

export default function ErrorBoundary({
  error,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (!isChunkLoadError(error)) return;
    // Retry while this screen is up (Dec 12 2026 night): a single
    // attempt can fail because the local server was still busy
    // starting (probe fails) or because the one-per-minute guard
    // was still holding from a just-fired reload. recoverFrom-
    // ChunkError is itself probe-gated and guard-capped, so
    // polling it can never reload-loop — it heals the moment the
    // server answers and the guard allows, with no human tap.
    void recoverFromChunkError();
    const timer = setInterval(() => void recoverFromChunkError(), 5000);
    return () => clearInterval(timer);
  }, [error]);

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0b0f0d",
        color: "#e7f0ea",
        fontFamily: "system-ui, sans-serif",
        textAlign: "center",
        padding: 24,
      }}
    >
      <div>
        <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>
          This page could not load
        </h1>
        <p style={{ color: "#9fb3a8", margin: "0 0 16px", lineHeight: 1.5 }}>
          The app is recovering. If this screen stays, press Reload.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            background: "#059669",
            color: "#fff",
            border: 0,
            borderRadius: 10,
            padding: "10px 22px",
            fontSize: 15,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Reload
        </button>
      </div>
    </main>
  );
}
`;

// ------------------------------------------------------------------
// Emitted: app/global-error.tsx (self-contained — it replaces the
// root layout, so it must not depend on the chunk graph that just
// failed; the recovery logic is duplicated in miniature with the
// same guard key/window as lib/chunk-recovery.ts).
// ------------------------------------------------------------------
const GLOBAL_ERROR_TSX = String.raw`"use client";

// Global error boundary (desktop build, Dec 12 2026) — renders
// when the root layout itself throws, the exact shape of a
// stale-document chunk failure after an update. Self-contained
// on purpose: no imports beyond React, inline styles, and the
// same guarded recovery as lib/chunk-recovery.ts (same
// sessionStorage key, one auto-reload per minute, fresh HTML
// proven before the cached document is dropped).
import { useEffect } from "react";

const GUARD_KEY = "asantech.chunk-recovery-at";
const WINDOW_MS = 60_000;
const CHUNK_PATTERN =
  /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Loading CSS chunk/i;

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    const message = error?.message ?? "";
    if (error?.name !== "ChunkLoadError" && !CHUNK_PATTERN.test(message)) {
      return;
    }
    // Retry while this screen is up (Dec 12 2026 night): one
    // attempt can fail on a busy-starting server (probe fails)
    // or a still-holding guard; polling the probe-gated,
    // guard-capped attempt heals by itself, never loops.
    const attempt = () => {
      try {
        const last = Number(sessionStorage.getItem(GUARD_KEY) || 0);
        if (last && Date.now() - last < WINDOW_MS) return;
      } catch {
        /* guard storage unavailable — still try once */
      }
      fetch(window.location.href, {
        cache: "no-store",
        credentials: "same-origin",
      })
        .then(async (res) => {
          if (!res || !res.ok) return;
          try {
            sessionStorage.setItem(GUARD_KEY, String(Date.now()));
          } catch {
            /* ignore */
          }
          try {
            const names = await caches.keys();
            await Promise.all(
              names
                .filter((n) => n.startsWith("asantech-pages-"))
                .map((n) => caches.delete(n)),
            );
          } catch {
            /* a failed purge must never block the reload */
          }
          window.location.reload();
        })
        .catch(() => {
          /* server unreachable — keep the cached document */
        });
    };
    attempt();
    const timer = setInterval(attempt, 5000);
    return () => clearInterval(timer);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0b0f0d",
          color: "#e7f0ea",
          fontFamily: "system-ui, sans-serif",
          textAlign: "center",
          padding: 24,
        }}
      >
        <main>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>
            This page could not load
          </h1>
          <p style={{ color: "#9fb3a8", margin: "0 0 16px", lineHeight: 1.5 }}>
            The app is recovering. If this screen stays, press Reload.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              background: "#059669",
              color: "#fff",
              border: 0,
              borderRadius: 10,
              padding: "10px 22px",
              fontSize: 15,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reload
          </button>
        </main>
      </body>
    </html>
  );
}
`;

// ------------------------------------------------------------------
// Anchors in existing files
// ------------------------------------------------------------------
const LAYOUT_IMPORT_ANCHOR = 'import { THEME_INIT_SCRIPT } from "@/lib/theme";';
const LAYOUT_IMPORT_NEW =
  LAYOUT_IMPORT_ANCHOR +
  '\nimport { CHUNK_RECOVERY_INIT_SCRIPT } from "@/lib/chunk-recovery";';

const LAYOUT_SCRIPT_ANCHOR =
  "<script dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT_SCRIPT }} />";
const LAYOUT_SCRIPT_NEW =
  "{/* Chunk-load self-recovery (desktop, Dec 12 2026): pre-paint\n" +
  "            listener ahead of Next's scripts — a stale cached document\n" +
  "            after an update must heal itself, never strand the till\n" +
  "            on an error boundary. See lib/chunk-recovery.ts. */}\n" +
  "        <script\n" +
  "          dangerouslySetInnerHTML={{ __html: CHUNK_RECOVERY_INIT_SCRIPT }}\n" +
  "        />\n" +
  "        " +
  LAYOUT_SCRIPT_ANCHOR;

const SW_ANCHOR = `          return fetch(request).then(function (res) {
            if (res.ok) {`;
const SW_NEW = `          return fetch(request).then(function (res) {
            if (res.status === 404) {
              // Chunk-load self-recovery (desktop, Dec 12 2026): a
              // 404 for a content-hashed static is definitive proof
              // the served document belongs to an OLDER build than
              // this server (the post-update stale replay). Drop
              // every pages cache so the next navigation fetches
              // fresh HTML instead of replaying the stale document
              // again; the page-side recovery listener performs
              // the reload. The shared static cache is untouched.
              caches.keys().then(function (keys) {
                keys.forEach(function (k) {
                  if (k.indexOf("asantech-pages-") === 0) caches.delete(k);
                });
              });
            }
            if (res.ok) {`;

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(`patch-chunk-recovery: ${msg}`);
  process.exit(1);
}

// Idempotency: everything present -> skip.
const layoutSrc = read(layoutFile);
const swSrc = read(swFile);
if (
  existsSync(libFile) &&
  existsSync(errorFile) &&
  existsSync(globalErrorFile) &&
  layoutSrc.includes(MARKER) &&
  swSrc.includes("Chunk-load self-recovery")
) {
  console.log("Chunk-load self-recovery already present — patch skipped.");
  process.exit(0);
}

// Drift checks before writing anything.
for (const [file, content] of [
  [libFile, LIB],
  [errorFile, ERROR_TSX],
  [globalErrorFile, GLOBAL_ERROR_TSX],
]) {
  if (existsSync(file) && read(file) !== content) {
    fail(`${file} exists with different content — refusing to overwrite.`);
  }
}
if (count(layoutSrc, LAYOUT_IMPORT_ANCHOR) !== 1) {
  fail("layout.tsx THEME_INIT_SCRIPT import anchor drifted.");
}
if (count(layoutSrc, LAYOUT_SCRIPT_ANCHOR) !== 1) {
  fail("layout.tsx SIDEBAR_INIT_SCRIPT tag anchor drifted.");
}
if (count(swSrc, SW_ANCHOR) !== 1) {
  fail("public/sw.js static-fetch anchor drifted.");
}

writeFileSync(libFile, LIB);
console.log("lib/chunk-recovery.ts written.");
writeFileSync(errorFile, ERROR_TSX);
console.log("app/error.tsx written.");
writeFileSync(globalErrorFile, GLOBAL_ERROR_TSX);
console.log("app/global-error.tsx written.");
writeFileSync(
  layoutFile,
  layoutSrc
    .replace(LAYOUT_IMPORT_ANCHOR, LAYOUT_IMPORT_NEW)
    .replace(LAYOUT_SCRIPT_ANCHOR, LAYOUT_SCRIPT_NEW),
);
console.log("app/layout.tsx: chunk-recovery init script inlined pre-paint.");
writeFileSync(swFile, swSrc.replace(SW_ANCHOR, SW_NEW));
console.log("public/sw.js: static 404 purges stale pages caches.");
console.log("Chunk-load self-recovery patch applied.");
