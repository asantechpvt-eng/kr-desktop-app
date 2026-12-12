// Behavioural tests for patch-chunk-recovery (owner, Dec 12 2026
// evening — after the 2.55 update the till opened to Next's
// default "This page couldn't load" boundary: the service worker
// replayed the previous build's cached document, a chunk missing
// from the static cache 404'd on the new server, ChunkLoadError,
// and nothing self-healed).
//
// The patch is run against a minimal fixture POS tree, then the
// EMITTED artefacts are executed for real:
//   - lib/chunk-recovery.ts's CHUNK_RECOVERY_INIT_SCRIPT runs in
//     node:vm with fake window/sessionStorage/fetch/caches/
//     location; chunk-error events are fired at it and the
//     probe -> purge -> reload-once behaviour (and its loop
//     guard, and the server-down no-op) is asserted.
//   - the patched public/sw.js runs in node:vm (same approach as
//     the POS tree's public/sw.test.ts); a static-chunk 404 must
//     purge the pages caches and keep the static cache, a 200
//     must purge nothing.
//   - the pure guard helpers' constants in the emitted TS are
//     pinned to the same key/window the inline script uses, so
//     the three consumers can never drift apart.
//
// Run: node --test tests/chunk-recovery.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as vm from "node:vm";

const PATCH = new URL("../scripts/patch-chunk-recovery.mjs", import.meta.url)
  .pathname;

// Minimal fixture tree carrying the patch's anchors verbatim.
function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "chunk-recovery-"));
  const app = join(root, "apps", "app");
  mkdirSync(join(app, "app"), { recursive: true });
  mkdirSync(join(app, "lib"), { recursive: true });
  mkdirSync(join(app, "public"), { recursive: true });
  writeFileSync(
    join(app, "app", "layout.tsx"),
    [
      'import { SIDEBAR_INIT_SCRIPT } from "@/lib/sidebar";',
      'import { THEME_INIT_SCRIPT } from "@/lib/theme";',
      "export default function RootLayout({ children }) {",
      "  return (",
      "    <html><body>",
      "        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT_SCRIPT }} />",
      "        {children}",
      "    </body></html>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(app, "public", "sw.js"),
    [
      'var PAGES_VERSION = "asantech-pages-test";',
      "function handleStatic(request) {",
      "  return caches.match(request).then(function (hit) {",
      "    if (hit) return hit;",
      "          return fetch(request).then(function (res) {",
      "            if (res.ok) {",
      "              var copy = res.clone();",
      '              caches.open("asantech-static-v1").then(function (cache) {',
      "                cache.put(request, copy);",
      "              });",
      "            }",
      "            return res;",
      "          });",
      "  });",
      "}",
      "",
    ].join("\n"),
  );
  execFileSync("node", [PATCH, root], { encoding: "utf8" });
  // Idempotent: a second run must skip, not fail or double-apply.
  const second = execFileSync("node", [PATCH, root], { encoding: "utf8" });
  assert.match(second, /already present/);
  return {
    root,
    lib: readFileSync(join(app, "lib", "chunk-recovery.ts"), "utf8"),
    errorTsx: readFileSync(join(app, "app", "error.tsx"), "utf8"),
    globalErrorTsx: readFileSync(join(app, "app", "global-error.tsx"), "utf8"),
    layout: readFileSync(join(app, "app", "layout.tsx"), "utf8"),
    sw: readFileSync(join(app, "public", "sw.js"), "utf8"),
  };
}

const fx = makeFixture();

// Extract the init-script string the lib builds. The lib assembles
// it from concatenated literals + the two constants; evaluate just
// that export with the constants in scope.
function extractInitScript(libSource) {
  const start = libSource.indexOf("export const CHUNK_RECOVERY_INIT_SCRIPT =");
  assert.ok(start !== -1, "init script export missing");
  const expr = libSource.slice(start).replace(/^export const [^=]+=/, "").trim();
  const body = expr.replace(/;\s*$/, "");
  const fn = new Function(
    "CHUNK_RECOVERY_GUARD_KEY",
    "CHUNK_RECOVERY_WINDOW_MS",
    `return (${body});`,
  );
  return fn("asantech.chunk-recovery-at", 60_000);
}

const INIT_SCRIPT = extractInitScript(fx.lib);

// Run the init script against fakes; returns handles to fire
// events and inspect effects.
function runInitScript({ probeOk = true, guardAt = null } = {}) {
  const listeners = {};
  const store = new Map();
  if (guardAt !== null) store.set("asantech.chunk-recovery-at", String(guardAt));
  const deleted = [];
  const state = { reloads: 0, probes: 0 };
  const sandbox = {
    console,
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    fetch: async () => {
      state.probes += 1;
      if (!probeOk) throw new Error("network down");
      return { ok: true };
    },
    location: {
      href: "http://127.0.0.1:3000/login",
      reload: () => {
        state.reloads += 1;
      },
    },
    caches: {
      keys: async () => [
        "asantech-static-v1",
        "asantech-pages-desktop-old",
        "asantech-pages-desktop-new",
      ],
      delete: async (name) => {
        deleted.push(name);
        return true;
      },
    },
  };
  sandbox.window = {
    addEventListener: (type, fn) => {
      (listeners[type] ??= []).push(fn);
    },
    caches: sandbox.caches,
  };
  vm.createContext(sandbox);
  vm.runInContext(INIT_SCRIPT, sandbox);
  const fire = (type, event) => {
    for (const fn of listeners[type] ?? []) fn(event);
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { fire, settle, state, deleted, store };
}

test("patch emits all layers and wires the layout pre-paint", () => {
  assert.match(fx.layout, /CHUNK_RECOVERY_INIT_SCRIPT/);
  assert.ok(
    fx.layout.indexOf("CHUNK_RECOVERY_INIT_SCRIPT }}") <
      fx.layout.indexOf("SIDEBAR_INIT_SCRIPT }}"),
    "recovery script must inline before the other init scripts",
  );
  assert.match(fx.errorTsx, /isChunkLoadError\(error\)/);
  assert.match(fx.errorTsx, /recoverFromChunkError\(\)/);
  assert.match(fx.globalErrorTsx, /asantech\.chunk-recovery-at/);
  assert.match(fx.sw, /Chunk-load self-recovery/);
  // Guard constants pinned across consumers.
  assert.match(fx.lib, /CHUNK_RECOVERY_GUARD_KEY = "asantech\.chunk-recovery-at"/);
  assert.match(fx.lib, /CHUNK_RECOVERY_WINDOW_MS = 60_000/);
  assert.match(fx.globalErrorTsx, /WINDOW_MS = 60_000/);
});

test("stale-document chunk 404: probe, purge pages caches only, reload once", async () => {
  const env = runInitScript();
  env.fire("error", {
    target: {
      tagName: "SCRIPT",
      src: "http://127.0.0.1:3000/_next/static/chunks/app/login/page-oldhash.js",
    },
  });
  await env.settle();
  assert.equal(env.state.probes, 1);
  assert.deepEqual(env.deleted.sort(), [
    "asantech-pages-desktop-new",
    "asantech-pages-desktop-old",
  ]);
  assert.equal(env.state.reloads, 1);
  assert.ok(env.store.has("asantech.chunk-recovery-at"), "guard stamped");
});

test("loop guard: a second chunk error inside a minute never reloads again", async () => {
  const env = runInitScript({ guardAt: Date.now() - 5_000 });
  env.fire("unhandledrejection", {
    reason: Object.assign(new Error("Loading chunk 123 failed."), {
      name: "ChunkLoadError",
    }),
  });
  await env.settle();
  assert.equal(env.state.reloads, 0);
  assert.deepEqual(env.deleted, []);
});

test("guard expiry: after a minute a fresh failure may recover again", async () => {
  const env = runInitScript({ guardAt: Date.now() - 61_000 });
  env.fire("error", { message: "Loading chunk app-till failed." });
  await env.settle();
  assert.equal(env.state.reloads, 1);
});

test("server unreachable: no purge, no reload — offline boot preserved", async () => {
  const env = runInitScript({ probeOk: false });
  env.fire("error", {
    target: {
      tagName: "SCRIPT",
      src: "http://127.0.0.1:3000/_next/static/chunks/x.js",
    },
  });
  await env.settle();
  assert.equal(env.state.probes, 1);
  assert.deepEqual(env.deleted, []);
  assert.equal(env.state.reloads, 0);
});

test("non-chunk errors and foreign scripts are ignored", async () => {
  const env = runInitScript();
  env.fire("error", { message: "TypeError: cannot read properties of null" });
  env.fire("error", {
    target: { tagName: "SCRIPT", src: "http://127.0.0.1:3000/other.js" },
  });
  env.fire("unhandledrejection", { reason: new Error("api 500") });
  await env.settle();
  assert.equal(env.state.probes, 0);
  assert.equal(env.state.reloads, 0);
});

// --- Service worker layer -------------------------------------------

function runSw(fetchImpl) {
  const deleted = [];
  const sandbox = {
    console,
    fetch: fetchImpl,
    caches: {
      match: async () => undefined,
      open: async () => ({ put: async () => {} }),
      keys: async () => [
        "asantech-static-v1",
        "asantech-pages-desktop-old",
      ],
      delete: async (name) => {
        deleted.push(name);
        return true;
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fx.sw, sandbox);
  return { sandbox, deleted };
}

test("SW: static chunk 404 purges pages caches, keeps static, returns 404", async () => {
  const { sandbox, deleted } = runSw(async () => ({
    ok: false,
    status: 404,
    clone() {
      return this;
    },
  }));
  const res = await sandbox.handleStatic({
    url: "http://127.0.0.1:3000/_next/static/chunks/gone.js",
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.status, 404);
  assert.deepEqual(deleted, ["asantech-pages-desktop-old"]);
});

test("SW: static chunk 200 purges nothing", async () => {
  const { sandbox, deleted } = runSw(async () => ({
    ok: true,
    status: 200,
    clone() {
      return this;
    },
  }));
  const res = await sandbox.handleStatic({
    url: "http://127.0.0.1:3000/_next/static/chunks/ok.js",
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.status, 200);
  assert.deepEqual(deleted, []);
});
