// kkr-desktop-sync CLI
//   node sync.mjs [push|pull|full] [--config path]
// Auth from env only: KKR_SYNC_COOKIE, or KKR_SYNC_EMAIL + KKR_SYNC_PASSWORD.
// Never pass credentials on the command line (they land in shell history).
import { loadConfig } from "./lib/config.mjs";
import { runSync } from "./lib/engine.mjs";

const mode = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "full";
const configFlag = process.argv.indexOf("--config");
const overrides = configFlag >= 0 ? { config: process.argv[configFlag + 1] } : {};

if (!["push", "pull", "full"].includes(mode)) {
  console.error("usage: node sync.mjs [push|pull|full] [--config path]");
  process.exit(2);
}

const cfg = await loadConfig(overrides);
console.log(`[sync] ${mode} -> ${cfg.baseUrl} (tenant ${cfg.tenant})`);
try {
  const result = await runSync(cfg, mode);
  console.log(JSON.stringify(result, null, 2));
  console.log(`[sync] done — last synced: ${result.at}`);
} catch (e) {
  console.error(`[sync] FAILED: ${e.message}`);
  process.exit(1);
}
