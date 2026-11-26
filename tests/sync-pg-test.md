# Sync Postgres-path test — 22/22 PASS (Nov 25, 2026 ~04:16 PKT)

`tests/run-sync-pg-test.mjs` — the Phase 3 integration test. Runs the
sync engine against the mock staging server, but the pull's upserts
execute FOR REAL against the local Postgres (`kkr_desktop_local`), the
backup takes the REAL `pg_dump` path, and the Tauri sync-state file
contract is verified. No staging/live contact.

## Setup used
- Local server on :3100 restarted first (it had died in a runtime
  restart; `tests/run-local-server.sh`, /login 200).
- `sync_stock_snapshot` table created in the local DB (was missing —
  sync-only table, local DDL, not the POS repo).
- Precheck: `kkr_desktop` is a Postgres superuser; manual `pg_dump`
  779 KB, `pg_restore -l` 1790 lines incl. `TABLE DATA public menu_items`.
- A REAL order punched on the local server first (2x Karahi + 4x Naan,
  Rs 1,416.00, paid) so the pushed sale has a real local Postgres row.

## Results (22 checks)
```
PASS pre: Karahi is 50000 in Postgres before pull
PASS push: sale created exactly once on mock server
PASS push: sale left the local outbox (local state updated)
PASS backup: pg_dump path taken (.dump, not json-snapshot)
PASS backup: .dump file exists and is non-empty
PASS backup: pg_restore -l lists the dump (incl. menu_items data)
PASS pull/pg: cloud price landed in Postgres (Karahi 50000 -> 55000)
PASS pull/pg: unchanged item untouched in Postgres (Naan 5000)
PASS pull/pg: new cloud item inserted in Postgres (Fresh Roti 7500)
PASS pull/pg: variant price updated in Postgres (50000 -> 55000)
PASS pull/pg: stock snapshot rows in Postgres (2 rows for branch)
PASS pull/pg: engine reports pg.applied=true
PASS pull/pg: price change reported (50000 -> 55000)
PASS pull/json: mirror matches Postgres (Karahi 55000)
PASS till wins: sold order keeps OLD price in JSON store
PASS till wins: pushed sale's local Postgres row unchanged by pull
PASS state: lastSyncedAt stamped, push count 1
PASS tauri: sync-state file written with last_synced = state stamp
PASS backup: dump restores into scratch DB (menu_items count matches)
PASS config: default tauriState resolves to tests/tauri-sync-state.json
PASS tauri: default Linux mirror file written on sync run
PASS cleanup: Karahi price restored to 50000

22/22 passed
```

## Fixes made during this run (both real bugs, both fixed + re-proven)
1. **Config path bug**: `paths.tauriState` default used
   `path.resolve(DIR, "..", "tests", ...)` — but `DIR` is `sync/lib`,
   so it resolved to `sync/tests/tauri-sync-state.json` (stray dir
   created, since removed). Fixed to `DIR/../..` → project
   `tests/tauri-sync-state.json`.
2. **Test bug**: an edit accidentally deleted the `pg_restore -l`
   assignment, so that check asserted on an empty string (21/22).
   Restored the assignment; re-ran to 22/22.

## Regression re-runs (same morning, after the engine changes)
- `tests/local-proof.mjs`: **10/10 PASS** (LOCAL PROOF: ALL PASS).
- `tests/run-sync-mock-test.mjs`: **18/18 PASS** (exit 0).
- Local DB left clean: Karahi 50000, Naan 5000, variants 0, snapshot 0,
  orders 8 (7 paid — local-proof runs + this test's real orders).
  Local server :3100 still up (/login 200).

## Notes
- The test is resume-safe (pre-cleanup resets the touched rows); a
  killed run can simply be re-run. It punches one real local order per
  run — orders accumulate in the local test DB, same as local-proof's.
- The Tauri mirror file `tests/tauri-sync-state.json` is a live state
  file: every sync run (including the mock test's auth-failure run)
  overwrites it, so its content always reflects the MOST RECENT run.
