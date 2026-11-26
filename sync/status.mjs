// Tiny status reader for the desktop UI: prints the last-synced stamp.
//   node status.mjs [--config path]
// Prints e.g. "last synced: 25/11/2026, 08:15:00 (pushed 12, pulled 140)".
import { loadConfig } from "./lib/config.mjs";
import { formatStatus, readState } from "./lib/state.mjs";

const configFlag = process.argv.indexOf("--config");
const overrides = configFlag >= 0 ? { config: process.argv[configFlag + 1] } : {};
const cfg = await loadConfig(overrides);
const state = await readState(cfg.paths.state);
console.log(formatStatus(state));
