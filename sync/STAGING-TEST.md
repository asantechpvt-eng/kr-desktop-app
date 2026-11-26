# Staging test — real run checklist (BLOCKED: credentials needed)

> Status Nov 25, 2026: the engine is built and mock-tested 18/18
> (`tests/sync-mock-test.md`). The real staging run below has NOT been
> executed — no staging credentials were supplied, and none were pulled
> from memory, the vault, or any file. Execute this checklist the moment
> credentials are supplied.

## 1. Credentials needed (parent/owner to supply)
- [ ] Staging cashier login: **email + password** for a cashier (or
      owner/supervisor) account on **staging** `kkr.asanaipos.com`.
      The account needs the `till.pay` permission (owner / supervisor /
      cashier roles have it; a waiter account will get 403 — that is
      itself a valid negative check).
- [ ] Staging **branch UUID** for the KKR staging branch (for the
      `GET /api/inventory/stock?branchId=…` pull leg).
- [ ] Confirmation that staging is the target — **NEVER run this
      against live `pos.kkrrestaurant.com`**.
- Supply them as env vars at run time (do NOT paste them into any
  file, and do NOT commit them):
  `KKR_SYNC_EMAIL`, `KKR_SYNC_PASSWORD`, `KKR_SYNC_BRANCH_ID`.

## 2. Prep (on this VM, project dir `~/workspace/kkr-desktop-app/`)
- [ ] Confirm staging is up: `curl -s -o /dev/null -w "%{http_code}\n" https://kkr.asanaipos.com/login` → expect `200`.
- [ ] Note the staging order count baseline (read-only check, via the
      staging UI or a read API — record the number before the test).
- [ ] Seed the local outbox: copy the test seed or craft one real
      offline sale in the local POS, so `local/outbox.json` holds at
      least: 1 new `offline_sale` (paid, 1–2 lines, known totals),
      1 `till_expense` session op. Record their `clientRef`s.
- [ ] Seed the local store (`local/store.json`) with one item whose
      local price DIFFERS from staging's cloud price, so the pull leg
      has something to prove. Record both prices.
- [ ] Back up the seed files: `cp local/outbox.json /tmp/outbox.seed.json`
      and `cp local/store.json /tmp/store.seed.json` (so the run can be
      repeated).

## 3. Commands
```bash
cd ~/workspace/kkr-desktop-app
export KKR_SYNC_BASE_URL=https://kkr.asanaipos.com
export KKR_SYNC_EMAIL='<staging cashier email>'
export KKR_SYNC_PASSWORD='<staging cashier password>'
export KKR_SYNC_BRANCH_ID='<staging branch UUID>'

node sync/sync.mjs full
node sync/status.mjs
```

## 4. What to verify (tick each one off live)
- [ ] Exit code `0`, output shows `push.attempted` ≥ 2 and no `error`.
- [ ] **Push**: the new sale exists on staging (same `clientRef`, same
      totals to the paisa, same sold prices) — check via staging UI /
      orders list. Exactly ONE order for that `clientRef`.
- [ ] **Idempotency**: run `node sync/sync.mjs push` a second time
      with the same seeded outbox restored (`cp /tmp/outbox.seed.json
      local/outbox.json`) — the server must answer `duplicate` for the
      already-pushed sale and create NO second order.
- [ ] **Pull**: the seeded item's local price now equals the staging
      cloud price; any item that exists only on staging now exists
      locally; the pushed sale's local record still shows its OLD sold
      price (till wins).
- [ ] **State**: `node sync/status.mjs` prints a current
      `last synced: …` stamp with pushed/pulled counts; `sync/state.json`
      `lastError` is `null`.
- [ ] **Backup**: `local/backups/` holds a new `kkr-local-<ts>.dump`
      (real pg_dump — NOT a `.json-snapshot`) dated before the push;
      total kept ≤ 7.
- [ ] **Auth negative** (optional, same run): wrong password →
      `login failed: HTTP 401`, exit 1, nothing pushed.
- [ ] Staging order count after = baseline + exactly the number of new
      sales pushed (no duplicates).

## 5. If something fails
- `401` → credentials wrong/expired, or the account is not a staging
  account. Re-supply; do NOT retry more than 3 times (lockout risk).
- `403` on push → the account lacks `till.pay` (waiter role?). Use a
  cashier/owner account.
- `400 ops must be a non-empty array` → outbox file empty or malformed;
  re-seed from `/tmp/outbox.seed.json`.
- Per-op `error` with `retryable: true` → op stays queued; fix the
  cause (e.g. closed till session on staging — open one first) and
  re-run. `retryable: false` → op is marked `failed` in the outbox;
  inspect `lastError`, do NOT hand-edit the server.
- Any `500`/transport error → nothing is marked synced (silence is
  never success); the ops stay queued for the next run.

## 6. Sign-off
Record in `tests/sync-staging-test.md`: date/time, who supplied
credentials, commands run, per-check tick results, staging order
count before/after, and the `status.mjs` output. Only then is the
sync engine "staging-verified".
