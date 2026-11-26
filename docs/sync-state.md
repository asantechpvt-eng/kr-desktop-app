# Sync-state file contract (Tauri side)

The sync engine writes the last-synced stamp to TWO files on every run,
so the desktop UI never has to shell out to Node to show it.

## Windows (production path)

```
%APPDATA%\com.asantech.kkr-desktop\sync-state.json
```

On Windows the Tauri app writes/reads this path directly (Tauri
`app_data_dir()`). The Node engine resolves it from
`process.env.APPDATA` when `process.platform === "win32"`.

## Linux (dev mirror)

```
<project>/tests/tauri-sync-state.json
```

On Linux the engine mirrors the file under the project dir so the
contract can be tested without Windows. Override with env
`KKR_SYNC_TAURI_STATE` (or `paths.tauriState` in config).

## Contents

```json
{
  "app": "KKR Desktop POS",
  "schema": 1,
  "last_synced": "2026-11-25T04:16:15.354Z",
  "last_push_count": 5,
  "last_pull_count": 5,
  "last_error": null,
  "updated_at": "2026-11-25T04:16:22.477Z",
  "windows_path": "%APPDATA%\\com.asantech.kkr-desktop\\sync-state.json"
}
```

| Key | Meaning |
| --- | --- |
| `last_synced` | ISO timestamp of the last **successful** sync run (push and/or pull). `null` if no successful sync yet. Snake_case — the Tauri side expects this exact key. |
| `last_push_count` | Ops attempted in the last successful run's push (0 if the run was pull-only). |
| `last_pull_count` | Items + stock rows applied in the last successful run's pull. |
| `last_error` | Error message of the last FAILED run, else `null`. |
| `updated_at` | ISO timestamp of the last write to this file — fresh on EVERY run, success or failure. Use it to tell a stale file from a fresh one. |
| `windows_path` | Reminder of the production path (documentation value, not used at runtime). |

## Rules

- **Written on every sync run** (push, pull, or full) — success or
  failure. A failed run still writes the file with a fresh
  `updated_at`, but `last_synced` does NOT advance: a failed run must
  never pretend the data is fresh.
- `last_synced` always equals `sync/state.json`'s `lastSyncedAt`
  after a successful run (same value, different key casing).
- The engine's own state file `sync/state.json` (camelCase keys) is
  unchanged and remains the source of truth; this file is a read
  mirror for the Tauri UI.
- The file is a live runtime state file — every sync run (including
  test runs) overwrites it. Never hand-edit it to claim a sync.

## Proven

`tests/run-sync-pg-test.mjs` 22/22 (Nov 25, 2026): the file is written
with `last_synced` equal to the state stamp, and the default Linux
mirror path resolves to `tests/tauri-sync-state.json` and is written
on a sync run. Record: `tests/sync-pg-test.md`.
