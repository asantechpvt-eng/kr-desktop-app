// Sync defaults test — owner (Nov 30 2026): Live
// (pos.kkrrestaurant.com) is the DEFAULT sync target and sync is
// ON by default; the sync login is captured at desktop sign-in.
//
// Proves:
//   1. config.mjs: no env + no file baseUrl -> Live; env override
//      still wins (the staging E2E harness path).
//   2. The one-time settings migration decision table (mirror of
//      migrate_sync_defaults in src-tauri/src/main.rs — the Rust
//      cannot execute on this VM, so the table is proven here and
//      the Rust is parse-checked with rustfmt; keep the two in
//      step).
//   3. The capture_sync_login decision table (same mirror note).
//
// Run:  node tests/run-sync-defaults-test.mjs
// Exit 0 = all pass.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const results = [];
function check(name, fn) {
  try { fn(); results.push(`PASS ${name}`); }
  catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
}

// --- 1. config.mjs default target ---
delete process.env.KKR_SYNC_BASE_URL;
const { loadConfig } = await import("../sync/lib/config.mjs");
const tmp = await mkdtemp(path.join(os.tmpdir(), "kkr-defaults-test-"));
const emptyCfg = path.join(tmp, "empty.json");
await writeFile(emptyCfg, "{}");

const fresh = await loadConfig({ config: emptyCfg });
check("config: fresh install (no env, no file baseUrl) -> Live", () => {
  assert.equal(fresh.baseUrl, "https://pos.kkrrestaurant.com");
});

process.env.KKR_SYNC_BASE_URL = "https://kkr.asanaipos.com";
const overridden = await loadConfig({ config: emptyCfg });
check("config: env override still wins (staging test harness)", () => {
  assert.equal(overridden.baseUrl, "https://kkr.asanaipos.com");
});
delete process.env.KKR_SYNC_BASE_URL;

// --- 2. Migration decision table (mirror of migrate_sync_defaults) ---
// Rust:
//   if live_default_migrated -> untouched
//   saved target "" or "staging" -> { target: "live", enabled: true }
//   any other saved target      -> { target: saved, enabled: saved.enabled ?? false }
//   (marker stamped in every case)
function migrateDecision(settings) {
  if (settings.liveDefaultMigrated) return null; // untouched
  const saved = settings.target ?? "";
  if (saved === "" || saved === "staging") {
    return { target: "live", enabled: true, liveDefaultMigrated: true };
  }
  return {
    target: saved,
    enabled: settings.enabled ?? false,
    liveDefaultMigrated: true,
  };
}

check("migration: fresh install (no settings) -> live + enabled", () => {
  assert.deepEqual(migrateDecision({}), {
    target: "live", enabled: true, liveDefaultMigrated: true,
  });
});
check("migration: saved staging (owner's till PC) -> live + enabled", () => {
  assert.deepEqual(
    migrateDecision({ target: "staging", enabled: false, email: "x@y.z" }),
    { target: "live", enabled: true, liveDefaultMigrated: true },
  );
});
check("migration: saved live + deliberately OFF -> respected, marker only", () => {
  assert.deepEqual(
    migrateDecision({ target: "live", enabled: false }),
    { target: "live", enabled: false, liveDefaultMigrated: true },
  );
});
check("migration: saved live + ON -> respected", () => {
  assert.deepEqual(
    migrateDecision({ target: "live", enabled: true }),
    { target: "live", enabled: true, liveDefaultMigrated: true },
  );
});
check("migration: marker set -> never touched again (manual staging sticks)", () => {
  assert.equal(
    migrateDecision({ target: "staging", enabled: true, liveDefaultMigrated: true }),
    null,
  );
});

// --- 3. Capture decision table (mirror of capture_sync_login) ---
// Rust: empty email/password -> "skipped"; role not in
// {owner, supervisor, manager, cashier} -> "skipped_role";
// stored creds present AND last status != "login_failed" ->
// "kept"; otherwise -> "stored".
function captureDecision({ email, password, role, haveCreds, lastStatus }) {
  if (!email?.trim() || !password) return "skipped";
  if (!["owner", "supervisor", "manager", "cashier"].includes(role)) {
    return "skipped_role";
  }
  if (haveCreds && lastStatus !== "login_failed") return "kept";
  return "stored";
}

check("capture: first owner sign-in (no stored login) -> stored", () => {
  assert.equal(
    captureDecision({ email: "o@k.z", password: "p", role: "owner", haveCreds: false, lastStatus: "unknown" }),
    "stored",
  );
});
check("capture: cashier sign-in with working stored login -> kept (identity stable)", () => {
  assert.equal(
    captureDecision({ email: "c@k.z", password: "p", role: "cashier", haveCreds: true, lastStatus: "connected" }),
    "kept",
  );
});
check("capture: stored login known-bad (login_failed) -> replaced", () => {
  assert.equal(
    captureDecision({ email: "m@k.z", password: "p", role: "manager", haveCreds: true, lastStatus: "login_failed" }),
    "stored",
  );
});
check("capture: unreachable (network down) does NOT replace stored login", () => {
  assert.equal(
    captureDecision({ email: "m@k.z", password: "p", role: "supervisor", haveCreds: true, lastStatus: "unreachable" }),
    "kept",
  );
});
check("capture: waiter/rider sign-in never becomes the sync identity", () => {
  assert.equal(
    captureDecision({ email: "w@k.z", password: "p", role: "waiter", haveCreds: false, lastStatus: "unknown" }),
    "skipped_role",
  );
  assert.equal(
    captureDecision({ email: "r@k.z", password: "p", role: "rider", haveCreds: false, lastStatus: "unknown" }),
    "skipped_role",
  );
});
check("capture: empty credentials -> skipped", () => {
  assert.equal(
    captureDecision({ email: "", password: "p", role: "owner", haveCreds: false, lastStatus: "unknown" }),
    "skipped",
  );
  assert.equal(
    captureDecision({ email: "o@k.z", password: "", role: "owner", haveCreds: false, lastStatus: "unknown" }),
    "skipped",
  );
});

// --- 4. Sync ON/OFF gate + Off status (mirror of main.rs) ---
// Rust: start_auto_sync runs a cycle only when
// settings.enabled.unwrap_or(true); sync_settings_json reports
// status "off" whenever enabled is false; check_sync_connection
// returns "off" without probing when disabled.
function autoSyncRunsCycle(enabled) {
  return enabled ?? true;
}
function statusFor(enabled, stored) {
  return (enabled ?? true) ? stored : "off";
}

check("on/off: OFF -> auto-sync runs NO cycle at all", () => {
  assert.equal(autoSyncRunsCycle(false), false);
});
check("on/off: ON (and unset=ON by default) -> cycle runs", () => {
  assert.equal(autoSyncRunsCycle(true), true);
  assert.equal(autoSyncRunsCycle(undefined), true);
});
check("on/off: status plainly reads Off when disabled, whatever was stored", () => {
  assert.equal(statusFor(false, "connected"), "off");
  assert.equal(statusFor(false, "held"), "off");
  assert.equal(statusFor(true, "connected"), "connected");
  assert.equal(statusFor(true, "held"), "held");
  assert.equal(statusFor(undefined, "connected"), "connected");
});

// --- 5. Sync interval (mirror of main.rs, owner Dec 1 2026;
// Auto 60 -> 30 on Dec 11 2026 sync-cost audit: smaller
// backlog per cycle; the four choices unchanged) ---
// Rust: sync_interval_minutes — saved 15/30/60/120 kept;
// 0 (Auto), missing, or anything unknown -> 30.
// normalize_interval_minutes (on save) — 0/15/30/60/120 kept;
// anything else -> 0 (Auto). save_sync_settings with no
// interval keeps the saved choice.
function effectiveIntervalMinutes(stored) {
  return [15, 30, 60, 120].includes(stored) ? stored : 30;
}
function normalizeIntervalMinutes(value) {
  return [0, 15, 30, 60, 120].includes(value) ? value : 0;
}
function savedInterval(supplied, existing) {
  return normalizeIntervalMinutes(supplied ?? existing);
}

check("interval: the four choices are kept as-is", () => {
  for (const v of [15, 30, 60, 120]) {
    assert.equal(effectiveIntervalMinutes(v), v);
    assert.equal(normalizeIntervalMinutes(v), v);
  }
});
check("interval: Auto (0) runs every 30 min and stays stored as Auto", () => {
  assert.equal(effectiveIntervalMinutes(0), 30);
  assert.equal(normalizeIntervalMinutes(0), 0);
});
check("interval: missing / unknown / hostile values clamp to Auto (30 effective)", () => {
  for (const v of [undefined, null, 1, 7, 45, 999, -5, "30", NaN]) {
    assert.equal(effectiveIntervalMinutes(v), 30);
    assert.equal(normalizeIntervalMinutes(v), 0);
  }
});
check("interval: save without a value keeps the saved choice", () => {
  assert.equal(savedInterval(undefined, 30), 30);
  assert.equal(savedInterval(null, 0), 0);
  assert.equal(savedInterval(15, 30), 15);
  assert.equal(savedInterval(undefined, undefined), 0);
});
check("interval: fresh install (no settings) defaults to Auto 30", () => {
  assert.equal(effectiveIntervalMinutes(undefined), 30);
});

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
