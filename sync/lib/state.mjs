// Last-synced stamp: sync/state.json
// { lastSyncedAt, lastPushCount, lastPullCount, lastError, lastNotes[] }
// The desktop UI reads it via `node status.mjs` (or reads this file directly).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const emptyState = () => ({
  lastSyncedAt: null,
  lastPushCount: 0,
  lastPullCount: 0,
  lastError: null,
  lastNotes: [],
});

export async function readState(statePath) {
  try {
    return { ...emptyState(), ...JSON.parse(await readFile(statePath, "utf8")) };
  } catch {
    return emptyState();
  }
}

export async function writeState(statePath, patch) {
  const cur = await readState(statePath);
  const next = { ...cur, ...patch };
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

export function formatStatus(state) {
  if (!state.lastSyncedAt) return "last synced: never";
  const when = new Date(state.lastSyncedAt).toLocaleString("en-PK", { timeZone: "Asia/Karachi" });
  const err = state.lastError ? ` — last error: ${state.lastError}` : "";
  return `last synced: ${when} (pushed ${state.lastPushCount}, pulled ${state.lastPullCount})${err}`;
}

// Tauri-side sync-state file (Phase 3 contract) — the file the desktop UI
// reads. Windows: %APPDATA%\com.asantech.kkr-desktop\sync-state.json. Linux dev:
// mirrored under the project dir (see config paths.tauriState).
// Written on EVERY sync run (success or failure) with a fresh updated_at;
// last_synced advances ONLY on a successful run (a failed run must never
// pretend the data is fresh). Key name is `last_synced` (snake_case, as
// the Tauri side expects); state.json keeps its camelCase lastSyncedAt.
export async function writeTauriSyncState(tauriStatePath, state) {
  const payload = {
    app: "com.asantech.kkr-desktop",
    schema: 1,
    last_synced: state.lastSyncedAt ?? null,
    last_push_count: state.lastPushCount ?? 0,
    last_pull_count: state.lastPullCount ?? 0,
    last_error: state.lastError ?? null,
    updated_at: new Date().toISOString(),
    windows_path: "%APPDATA%\\com.asantech.kkr-desktop\\sync-state.json",
  };
  await mkdir(path.dirname(tauriStatePath), { recursive: true });
  await writeFile(tauriStatePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return payload;
}

export async function readTauriSyncState(tauriStatePath) {
  try {
    return JSON.parse(await readFile(tauriStatePath, "utf8"));
  } catch {
    return null;
  }
}
