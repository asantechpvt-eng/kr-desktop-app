# Sync engine — mock test results

- **Date:** 2026-11-25 (PKT)
- **Command:** `cd ~/workspace/kkr-desktop-app && node tests/run-sync-mock-test.mjs`
- **Mock server:** `tests/mock-server.mjs` — local HTTP server implementing
  `POST /api/auth/login`, `POST /api/till/sync`, `POST /api/till/session-ops`,
  `GET /api/menu/items`, `GET /api/inventory/stock` with the same verdict
  semantics as the real routes (`created` / `duplicate` / `error` +
  `code` / `retryable`). No staging credentials used; nothing touched
  staging or live.
- **Result: 18/18 passed** (run three times, same result each time;
  last run after removing an unused import — still 18/18).

## Checks (all PASS)
| # | Check | Result |
|---|-------|--------|
| 1 | push: new sale created exactly once on server | PASS |
| 2 | push: duplicate op NOT re-created (server still has 1 order for that ref; total created orders = 1) | PASS |
| 3 | push: session expense created | PASS |
| 4 | push: created + duplicate ops left the outbox | PASS |
| 5 | push: soft-reject (retryable) op STAYS queued, attempts bumped | PASS |
| 6 | push: hard-reject (retryable:false) op marked failed, kept visible | PASS |
| 7 | pull: cloud price wins locally (item-1 50000 → 55000 paisa) | PASS |
| 8 | pull: new cloud item-3 added locally | PASS |
| 9 | pull: sold order keeps its OLD price (till wins for sales) | PASS |
| 10 | pull: stock snapshot applied (2 rows, low-stock flag kept) | PASS |
| 11 | pull: price change reported in result (old 50000 → new 55000) | PASS |
| 12 | state: lastSyncedAt stamped, push/pull counts recorded, lastError null | PASS |
| 13 | backup: a backup was taken before push | PASS |
| 14 | backup: retention keeps last 7 (9 old + 1 new → 7) | PASS |
| 15 | backup: prune helper keeps newest 7 (verified by count) | PASS |
| 16 | status: `status.mjs` prints `last synced:` with the stamp | PASS |
| 17 | auth: wrong cookie → 401, sync aborts before pushing | PASS |
| 18 | auth: failed run did not create orders on server 2 | PASS |

## Also verified by hand (same day)
- `node sync/status.mjs` on the real (never-synced) state → `last synced: never`.
- `node sync/sync.mjs push` with no auth env → fails cleanly:
  `no auth: set KKR_SYNC_COOKIE (asantech_session=…) or KKR_SYNC_EMAIL +
  KKR_SYNC_PASSWORD in the environment`, exit 1, nothing pushed.

## Known limits (honest)
- The mock server is a faithful re-implementation of the verdict
  contract, not the real server: it cannot prove the real staging
  routes accept the engine's payloads, the real `till.pay` role gate,
  or the real `orders.client_ref` unique index. That is exactly what
  `sync/STAGING-TEST.md` covers once credentials are supplied.
- Backup in the mock run is the JSON-snapshot fallback (no local
  Postgres / `pg_dump` on this box — `pg_dump` path is code-reviewed
  only, not executed). The staging run must confirm a real `.dump`
  file is produced.
- Local store in the mock run is the JSON mirror (`local/store.json`);
  the production `psql` upsert path (`applyToPostgresSql()`) generates
  SQL that is asserted only by construction, not executed against a
  real Postgres — needs the local-Postgres leg (Phase 3) to execute.
