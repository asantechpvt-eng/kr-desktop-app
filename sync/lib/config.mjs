// Config loader — placeholders in config.json, secrets ONLY from env.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));

export async function loadConfig(overrides = {}) {
  const cfgPath = overrides.config || path.join(DIR, "..", "config.json");
  let file = {};
  try {
    file = JSON.parse(await readFile(cfgPath, "utf8"));
  } catch {
    file = {};
  }
  const cfg = {
    // Owner (Nov 30 2026): Live is the default sync target. The
    // shell always passes KKR_SYNC_BASE_URL + a generated config,
    // so this fallback only governs bare CLI runs.
    baseUrl: process.env.KKR_SYNC_BASE_URL || file.baseUrl || "https://pos.kkrrestaurant.com",
    tenant: process.env.KKR_SYNC_TENANT || file.tenant || "kkr",
    branchId: process.env.KKR_SYNC_BRANCH_ID || file.branchId || "",
    batchSize: Math.min(50, Number(process.env.KKR_SYNC_BATCH || file.batchSize || 50)),
    keepBackups: Number(file.keepBackups || 7),
    // Push time budget per cycle (Dec 11 2026): bounded drain,
    // remainder next cycle. Env override for tests/tuning.
    pushBudgetMs: Number(process.env.KKR_SYNC_PUSH_BUDGET_MS || file.pushBudgetMs || 240_000),
    // Pre-push pg_dump at most this often (Dec 11 2026).
    backupMinIntervalMs: Number(process.env.KKR_SYNC_BACKUP_MIN_INTERVAL_HOURS || file.backupMinIntervalHours || 6) * 3_600_000,
    paths: {
      outbox: overrides.outbox || process.env.KKR_SYNC_OUTBOX || file.paths?.outbox || "../local/outbox.json",
      // Bridge tracking (local order id -> server ids/status). The
      // desktop shell points this into the app-data sync dir.
      syncTracking: overrides.syncTracking || process.env.KKR_SYNC_TRACKING || file.paths?.syncTracking || "../local/sync-tracking.json",
      localStore: overrides.localStore || process.env.KKR_SYNC_STORE || file.paths?.localStore || "../local/store.json",
      state: overrides.state || process.env.KKR_SYNC_STATE || file.paths?.state || "./state.json",
      backups: overrides.backups || process.env.KKR_SYNC_BACKUPS || file.paths?.backups || "../local/backups",
      // Tauri-side sync-state file (Phase 3 contract). Windows: the real
      // path %APPDATA%\com.asantech.kkr-desktop\sync-state.json. Linux dev: mirror
      // under the project dir (tests/tauri-sync-state.json) for testing.
      tauriState: overrides.tauriState || process.env.KKR_SYNC_TAURI_STATE || file.paths?.tauriState ||
        (process.platform === "win32"
          ? path.join(process.env.APPDATA || "", "com.asantech.kkr-desktop", "sync-state.json")
          : path.resolve(DIR, "..", "..", "tests", "tauri-sync-state.json")),
    },
    // Tenant UUID for the local Postgres upserts (SET app.tenant_id + the
    // current_setting('app.tenant_id') in the generated SQL). Defaults to
    // the local seed tenant; override via KKR_LOCAL_TENANT_ID.
    localTenantId: process.env.KKR_LOCAL_TENANT_ID || file.localTenantId || "11111111-1111-1111-1111-111111111111",
    localDb: {
      host: process.env.KKR_LOCAL_DB_HOST || file.localDb?.host || "127.0.0.1",
      port: Number(process.env.KKR_LOCAL_DB_PORT || file.localDb?.port || 5432),
      database: process.env.KKR_LOCAL_DB_NAME || file.localDb?.database || "kkr_pos_local",
      user: process.env.KKR_LOCAL_DB_USER || file.localDb?.user || "kkr_local",
      // Password NEVER from config.json in production use — env only.
      password: process.env.KKR_LOCAL_DB_PASSWORD || "",
    },
    // Auth: env only. KKR_SYNC_COOKIE = full "asantech_session=<jwt>" value,
    // or KKR_SYNC_EMAIL + KKR_SYNC_PASSWORD to log in and capture it.
    cookie: process.env.KKR_SYNC_COOKIE || "",
    email: process.env.KKR_SYNC_EMAIL || "",
    password: process.env.KKR_SYNC_PASSWORD || "",
  };
  // Resolve relative paths against the sync/ dir.
  for (const k of Object.keys(cfg.paths)) {
    if (!path.isAbsolute(cfg.paths[k])) cfg.paths[k] = path.resolve(DIR, "..", cfg.paths[k]);
  }
  return { ...cfg, configPath: cfgPath };
}
