// kkr-desktop-sync CLI
//   node sync.mjs [push|pull|full|check] [--config path]
// Auth from env only: KKR_SYNC_COOKIE, or KKR_SYNC_EMAIL + KKR_SYNC_PASSWORD.
// Never pass credentials on the command line (they land in shell history).
//
// `check` mode (for the desktop shell's check_sync_connection):
// logs in, reads /api/me + /api/branches, prints ONE JSON line:
//   {"status":"connected","user":{...},"branches":[...]}
//   {"status":"login_failed","error":"..."}   (server reached, auth refused)
//   {"status":"unreachable","error":"..."}    (network/DNS/timeout)
// Always exits 0 — the shell parses the JSON. Nothing is pushed or
// pulled in check mode.
import { loadConfig } from "./lib/config.mjs";
import { ensureAuth, lowerSyncPriority, runSync } from "./lib/engine.mjs";
import { makeClient } from "./lib/cloudClient.mjs";

// Sync is background work — never let it compete with the POS
// for CPU (owner, Dec 1 2026). Children inherit the priority.
lowerSyncPriority();

const mode = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "full";
const configFlag = process.argv.indexOf("--config");
const overrides = configFlag >= 0 ? { config: process.argv[configFlag + 1] } : {};

if (!["push", "pull", "full", "check"].includes(mode)) {
  console.error("usage: node sync.mjs [push|pull|full|check] [--config path]");
  process.exit(2);
}

const cfg = await loadConfig(overrides);

if (mode === "check") {
  const out = { status: "unreachable", error: null, user: null, branches: [] };
  try {
    const cookie = await ensureAuth(cfg);
    const client = makeClient(cfg.baseUrl, cookie);
    const me = await client.getMe();
    const branchesRes = await client.getBranches();
    out.status = "connected";
    out.user = me?.user
      ? { id: me.user.id, email: me.user.email, role: me.user.role_name ?? null }
      : null;
    out.branches = (branchesRes?.branches ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      is_active: b.is_active !== false,
    }));
  } catch (e) {
    const msg = String(e?.message ?? e);
    // An HTTP answer (401/403/5xx, or the login route refusing)
    // means the server IS reachable but the login failed. A fetch
    // TypeError / DNS / timeout means unreachable.
    out.status =
      /HTTP \d{3}|login failed|unauthorized|forbidden/i.test(msg)
        ? "login_failed"
        : "unreachable";
    out.error = msg.slice(0, 300);
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

console.log(`[sync] ${mode} -> ${cfg.baseUrl} (tenant ${cfg.tenant})`);
try {
  const result = await runSync(cfg, mode);
  // Compact summary only: sync.log is append-only, and the
  // full result (every verdict + note) made it grow by
  // megabytes on backlog cycles (Dec 11 2026 cost audit).
  console.log(JSON.stringify({
    mode: result.mode,
    at: result.at,
    bridge: result.bridge
      ? { queued: result.bridge.queued, skipped: result.bridge.skipped, fetched: result.bridge.fetched, notes: (result.bridge.notes ?? []).slice(0, 20) }
      : null,
    push: result.push
      ? {
          attempted: result.push.attempted, created: result.push.created,
          duplicates: result.push.duplicates, failed: result.push.failed,
          kept: result.push.kept, held: result.push.held,
          deferred: result.push.deferred ?? 0, superseded: result.push.superseded ?? 0,
          backupSkipped: result.push.backupSkipped ?? null,
          pushError: result.push.pushError ?? null,
          notes: (result.push.notes ?? []).slice(0, 20),
        }
      : null,
    pull: result.pull
      ? { items: result.pull.items, stockRows: result.pull.stockRows, skipped: result.pull.skipped ?? false, stockSkipped: result.pull.stockSkipped ?? null }
      : null,
  }));
  console.log(`[sync] done — last synced: ${result.at}`);
} catch (e) {
  console.error(`[sync] FAILED: ${e.message}`);
  process.exit(1);
}
