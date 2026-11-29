# KKR Desktop Sync Engine — README + POS sync contract

Node.js built-ins only (`node:fetch`, `node:fs`, `node:child_process`).
No npm dependencies. Run from `sync/`: `node sync.mjs [push|pull|full|check]`,
`node status.mjs`. `npm test` runs the mock integration test.

## Purpose (owner, Nov 28, 2026) — read this first

**ALL restaurant work happens OFFLINE on the till PC.** The chosen
subdomain (staging `kkr.asanaipos.com` first, live
`pos.kkrrestaurant.com` later — picked in the app's Server Sync
control) exists ONLY for:

1. the **AsanAI agent to answer record questions** / the owner to
   check records through the agent, and
2. **BACKUP**.

The restaurant NEVER depends on the subdomain for daily work.
Consequences baked into this engine:

- Nothing in the till flow blocks on sync or on the subdomain
  being reachable — sync is background + non-fatal. Sync is ON
  by default with Live (pos.kkrrestaurant.com) as the default
  target (owner, Nov 30 2026; persistent across restarts, can be
  turned off or repointed in Server Sync settings).
- The **push leg (till → subdomain) is the critical direction**,
  because the agent reads records from the subdomain. The
  "last synced" stamp must therefore be accurate: it advances
  ONLY on a successful run, and it is surfaced in the Server Sync
  control + the `sync-state.json` file, because agent answers
  carry a "data last synced: <time>" stamp.
- The pull leg (master prices/stock down) is secondary: cloud
  wins for master data, the till wins for sales (see §2).

## The bridge (`lib/bridge.mjs`, Nov 28, 2026)

In the desktop app every order is saved to the LOCAL Postgres (the
server is on the till PC), so the web outbox is never filled and
the engine alone would sync nothing. The bridge closes that gap:
before each push it reads local orders that have not reached the
chosen server yet (tracked in `paths.syncTracking`), builds
`offline_sale` ops from orders + order_items + order_payments
(price snapshots AS SOLD, soldTotals, payments), lands each local
till session first via a `session_open` op (opener = the sync
login user — the server refuses sales on another cashier's
session), and appends the ops to the outbox file for the normal
drain. `clientRef` is the order's own `client_ref` when it is a
UUID, else a stable sha256-derived UUID of the order id — a
re-push is always a server-side duplicate, never a second sale.
Paid-after-push orders re-send with the same clientRef and the
server's pay leg settles them. Branch ids are mapped local →
target by name (the server checks the branch exists ON THE
TARGET); the target branch + sync user are resolved via
`GET /api/branches` + `GET /api/me` after login.

Known limitations (every skip is counted in the run notes —
nothing is silently dropped):

- **Voided orders never push** (the op contract has no voided
  finalStatus; the session-op `order_void` needs the voider's
  userId bound and local orders carry no `voided_by`) — phase 2.
- **Orders amended after push** (lines changed, still unpaid) are
  skipped — `saved_order_amend` needs the server order's expected
  total + `updated_at`, not tracked yet — phase 2.
- **Coupon / loyalty orders** are skipped (server-priced totals
  cannot be reconstructed).
- **Round-off orders** (`round_off_paisa != 0`) are skipped:
  `parseOfflineOp` validates `roundOffPaisa` but does not copy it
  into the parsed op at ref 12e19a06, so the server recomputation
  would refuse them.
- **Delivery rider is not carried** (validated on the target; a
  local rider id may not exist there). Address/phone/fee sync.
- **Session money ops** (expenses, receipts, closes, clock ops)
  are phase 2 — only `session_open` is bridged, so target
  sessions stay open. Sales still land on the right
  cashier/branch/day.
- A local session spanning **multiple trading days**: later-day
  sales can be refused `STALE_SESSION` by the server (its rule).
  Daily close/open — the normal till flow — never hits this.
- Item/table ids that don't exist on the target are scrubbed by
  the server (name snapshots carry the record).

## 1. The POS sync contract (read-only discovery, repo `~/workspace/asantech-pos`)

Sources verified Nov 25, 2026 (repo HEAD `c4c292f3` era):
`apps/app/lib/outbox.ts`, `apps/app/lib/offline.ts`,
`apps/app/app/api/till/sync/route.ts`,
`apps/app/app/api/till/session-ops/route.ts`,
`apps/app/app/api/menu/items/route.ts`,
`apps/app/app/api/inventory/stock/route.ts`,
`apps/app/lib/auth.ts`, `apps/app/app/api/auth/login/route.ts`.

### Auth — session cookie, not a token
- Login: `POST /api/auth/login` with `{ email, password }` (bcrypt-checked
  via `auth_lookup()`). Success sets an **httpOnly cookie
  `asantech_session`** (jose HS256 JWT, 12h). Every sync route calls
  `requireSession()` → **401 without a valid cookie**.
- The engine gets the cookie from env only: `KKR_SYNC_COOKIE`
  (full `asantech_session=…` value) or `KKR_SYNC_EMAIL` +
  `KKR_SYNC_PASSWORD` (logs in once, holds the cookie in memory).
  Nothing is hardcoded; `config.json` holds placeholders only.
- All sync routes also require a restaurant tenant
  (`requireRestaurantTenant`) and a role gate (see below).

### The outbox — `asantech.outbox.v1`
- The browser till queues offline work in **localStorage key
  `asantech.outbox.v1`** (`lib/outbox.ts`): `{ ops: [{ op, attempts,
  lastError, failed }], lastSyncAt }`. The desktop mirrors this file
  at `local/outbox.json` — the local POS sidecar appends ops in the
  exact same shape; the engine drains it, never invents ops.
- Every op carries **`clientRef`** (UUID, minted on the till) — the
  **idempotency key**. Server: `orders.client_ref` is **unique per
  tenant** (migration 006); session/money ops have their own unique
  `client_ref` indexes (migrations 114–116). A re-sent op returns the
  existing row — a duplicate sale is physically impossible.
- **An op leaves the queue ONLY on a server verdict of
  `created`/`duplicate`. Silence is never success** (Guarantee #1).
  A hard server rejection (`retryable: false`) marks the op `failed`:
  kept, visible, excluded from automatic drains until a human retries.
  `ALREADY_PAID` (order already paid on the server) resolves the op
  like a duplicate, with a cash-handling note (order number + amount)
  — the money is on the server exactly once.

### Push — `POST /api/till/sync` (sales + saved-order ops)
- Body `{ ops: [...] }`, **max 50 ops**, non-empty. Each op runs in its
  **own tenant transaction, in submission order**; one bad op never
  rolls back its neighbours. Response `{ results: [{ clientRef,
  status, orderId?, orderNumber?, priceVariancePaisa?, code?, error?,
  retryable?, amountPaisa? }] }`, `status` ∈ `created | duplicate |
  error`.
- Role gate: `till.pay` — **owner / supervisor / cashier only**.
  A waiter session must never push a settled sale.
- Op kinds: `offline_sale` (full sale snapshot — lines with
  **price snapshots as sold**, `soldTotals`, payments, `soldAt`,
  `finalStatus` open/held/paid, `payOrderId` for paying an existing
  server order), `saved_order_amend` / `saved_order_round` /
  `saved_order_customer` (version-checked against
  `expectedGrandTotalPaisa` + `expectedUpdatedAt`; never create an order).
- **Sold totals win**: the server recomputes from the op's price
  snapshots and must match `soldTotals` to the paisa. The same cart is
  also priced at sync-time DB prices; the signed difference lands in
  `orders.price_variance_paisa` (current − sold) — **recorded, never
  blocking**. A sale punched at an old price keeps its old price.
  `orders.synced_from_offline` is set on synced rows.

### Push — `POST /api/till/session-ops` (session/money ops)
- Same envelope (max 50, per-op verdicts, own transaction per op).
  Kinds: `till_expense`, `till_receipt`, `float_correction`,
  `session_close`, `clock_in`, `clock_out`, `khata_entry`,
  `order_void`, `drawer_entry_adjust`, `session_open`.
- **Drain order is the client's job**: sales first, then
  expenses/receipts, then the close, then clock-out. The server
  re-checks everything (session open, readiness, shift gate).

### Pull — master data DOWN only (cloud wins)
- `GET /api/menu/items` → `{ items: [{ id, category_id, name,
  name_ur, description, price_paisa, is_available, sort_order,
  variants: [{ id, name, price_paisa, price_delta_paisa, sort_order }]
  }] }`. Any signed-in restaurant session may read (writes need
  `menu.manage`, owner/supervisor only — the engine never writes up).
- `GET /api/inventory/stock?branchId=<uuid>` → `{ stock:
  [{ ingredient_id, quantity, stock_value_paisa, low_stock }], by_section,
  total_value_paisa, low_stock_count }`. Stock is **summed live from
  the append-only ledger, never a cached balance**. Role gate:
  `inventory.stock_page` (owner/accountant/supervisor/purchaser).
- The engine **never writes master data UP**. Pull applies cloud →
  local only (see §3).

## 2. Conflict rules (final, PLAN.md)
- **TILL WINS for offline sales**: a sale punched offline is fact
  (money taken, food served). Cloud never overwrites or duplicates it
  — enforced by `orders.client_ref` idempotency + sold-price snapshots.
- **CLOUD WINS for master price/stock changes**: the till pulls them
  down and never overwrites them with stale local master data.
- **Old-price sale + new cloud price**: the sale keeps its old price;
  future sales use the new price (proven in the mock test).

## 3. How the engine works
- **Push source — the local outbox file.** Web-till ops land there
  exactly as the browser till writes localStorage; desktop orders
  reach it through the **bridge** (above), which reconstructs the
  canonical sale payload from the local Postgres rows (the server
  re-derives every figure from the op's snapshots at sync time, so
  the reconstruction only has to reproduce the sold totals to the
  paisa — proven by the staging test).
- **Push flow**: `backup()` → **Phase 0**: `session_open` ops drain
  first (verdicts carry the server session id; sale ops'
  `local:<id>` session ids are rewritten from that mapping — a sale
  whose session never landed WAITS queued, never hard-fails) →
  split remaining ops (sales → `/api/till/sync`, session →
  `/api/till/session-ops`, close last, clock-out last) → batches of
  ≤50 → apply per-op verdicts → rewrite outbox with only
  kept/failed ops, in original order → fold verdicts into the
  bridge tracking file (server order/session ids).
- **Pull flow**: fetch menu items + stock → apply to the local store
  (JSON mirror of local Postgres) AND to the real local Postgres via
  `psql` (`lib/localStore.mjs` `applyPostgresPull()` runs the SQL
  `applyToPostgresSql()` generates — Phase 3, proven by
  `tests/run-sync-pg-test.mjs` 22/22). The Postgres apply runs BEFORE
  the JSON mirror is written, so a psql failure leaves both stores
  untouched. Tables/columns touched:
  - `menu_items`: `id` (key), `category_id`, `name`, `name_ur`,
    `description`, `price_paisa`, `is_available`, `sort_order`,
    `updated_at` — UPSERT by id. Cloud-deleted rows are NOT deleted
    locally; they are marked `is_available=false` (a sale may still
    reference them).
  - `item_variants`: `id` (key), `item_id`, `name`, `price_paisa`,
    `price_delta_paisa`, `sort_order` — UPSERT by id.
  - `sync_stock_snapshot` (sync-only table, NOT the ledger):
    `ingredient_id`, `branch_id`, `quantity`, `stock_value_paisa`,
    `low_stock`, `synced_at` — replaced per branch. The append-only
    inventory ledger is **never** written by pull; local stock moves
    only when the local POS sells/pays.
  - **Never touched by pull**: `orders`, `order_items`,
    `order_payments`, `till_sessions`, `till_expenses`,
    `till_receipts`.
- **State**: `sync/state.json` —
  `{ lastSyncedAt, lastPushCount, lastPullCount, lastError, lastNotes }`.
  `node status.mjs` prints e.g.
  `last synced: 25/11/2026, 08:15:00 (pushed 12, pulled 140)`.
  The desktop UI calls `status.mjs` (or reads `state.json` directly).
  Every sync run ALSO writes the Tauri-side file
  `%APPDATA%\com.asantech.kkr-desktop\sync-state.json` (`last_synced`,
  `last_push_count`, `last_pull_count`, `last_error`, `updated_at`) —
  on Linux the mirror is `tests/tauri-sync-state.json`. A failed run
  still writes the file (fresh `updated_at`) but `last_synced` does NOT
  advance. Full contract: `docs/sync-state.md`.

## 4. Backup rule
- **Before each push**, `pg_dump` the local DB to
  `local/backups/kkr-local-<timestamp>.dump` (via `node:child_process`,
  password from `KKR_LOCAL_DB_PASSWORD` env only). **Keep the last 7**;
  older dumps are deleted. If `pg_dump`/Postgres is absent (dev/mock),
  the engine takes a JSON snapshot of outbox + local store instead,
  labelled `.json-snapshot` so nobody mistakes it for a real dump.
- **Cloud copy on sync**: the push itself IS the cloud copy — once the
  server acks an op (`created`/`duplicate`), that record exists on the
  cloud too. No separate upload step exists or is needed.

## 5. Config
`sync/config.json` — `baseUrl` (default
`https://kkr.asanaipos.com`), `tenant`, `branchId`, `batchSize` (≤50),
`keepBackups` (7), paths, local DB connection (placeholders).
Overrides: env `KKR_SYNC_BASE_URL`, `KKR_SYNC_TENANT`,
`KKR_SYNC_BRANCH_ID`, `KKR_SYNC_OUTBOX`, `KKR_SYNC_STORE`,
`KKR_SYNC_STATE`, `KKR_SYNC_BACKUPS`, `KKR_SYNC_TRACKING`,
`KKR_SYNC_TAURI_STATE`, `KKR_LOCAL_DB_*`, `KKR_LOCAL_TENANT_ID`,
`KKR_SYNC_COOKIE` / `KKR_SYNC_EMAIL` + `KKR_SYNC_PASSWORD`.
CLI: `node sync.mjs [push|pull|full|check] [--config path]`.
`check` = login probe for the shell's connection status (prints one
JSON line: connected / login_failed / unreachable; pushes nothing).

In the desktop app the shell generates this config in the app-data
sync dir (`%APPDATA%\com.asantech.kkr-desktop\sync\config.json`)
from the Server Sync settings — target subdomain, local DB
(`postgres` superuser on the shell's own Postgres), paths under
app-data. Credentials ride env only (`KKR_SYNC_EMAIL` /
`KKR_SYNC_PASSWORD` / `KKR_LOCAL_DB_PASSWORD`).

## 6. Files
- `sync.mjs` — CLI entry. `status.mjs` — last-synced stamp reader.
- `lib/config.mjs` — config + env. `lib/state.mjs` — state.json +
  Tauri sync-state file.
- `lib/bridge.mjs` — local Postgres orders → outbox ops + tracking.
- `lib/outboxStore.mjs` — outbox file read/write, op split + batching.
- `lib/cloudClient.mjs` — login, fetch wrapper, verdict application.
- `lib/localStore.mjs` — local master-data apply (+ Postgres SQL gen
  and `applyPostgresPull()` execution).
- `lib/backup.mjs` — pg_dump / JSON snapshot + 7-retention.
- `lib/engine.mjs` — bridge + push/pull/full orchestration.
- `tests/mock-server.mjs`, `tests/run-sync-mock-test.mjs` — mock staging
  + integration tests (18 checks). Results: `tests/sync-mock-test.md`.
- `tests/run-sync-bridge-test.mjs` — bridge unit test (op building,
  Phase-0 drain, tracking reconcile; no database needed).
- `tests/run-sync-pg-test.mjs` — Postgres-path integration test
  (22 checks: real pull upserts, real pg_dump + restore, Tauri state
  file, till-wins). Results: `tests/sync-pg-test.md`.
  Needs the local server on :3100 (`tests/run-local-server.sh`).
- `STAGING-TEST.md` — checklist for the real staging run.

## 7. Staging test (Nov 28, 2026) — proven against kkr.asanaipos.com

End-to-end run from the dev VM (local PG16 with the exact desktop
first-run state — 139 migrations + live-copy seed + 900 parity +
seed-extra; local POS server on :3100; sync user = staging cashier
test account). Proven:
- paid takeaway order landed on staging (order #4, Rs 40.00, payment
  row intact); open dine-in landed (#5, Rs 21.60 incl. the 8%
  service-charge snapshot);
- pay-later: the open order paid locally afterwards landed as a
  follow-up op — staging #5 became paid (server verdict reads
  "duplicate"; the payment applies);
- tracking: the next run pushed only the new/changed orders;
- idempotency: re-pushing the same order (same clientRef) returned
  `duplicate`, staging count unchanged (17);
- pull: 142 items + 32 variants upserted into local Postgres;
  state.json + sync-state.json stamps advanced;
- `check` mode: connected (login + /api/me + /api/branches).

Findings folded back into the code:
- **STALE_SESSION**: if the target already has an OLD open till
  session for the sync account, session_open adopts it and sales
  fail `STALE_SESSION` (retryable:false — they stay failed in the
  outbox, visible, never silent). Operator fix on the target:
  close the old session for the sync account, then the failed ops
  can be retried. (Staging had a Nov 26 leftover session; closed
  it, sales rehomed to the fresh session and landed.)
- **Stock pull needs `inventory.stock_page`**: a cashier sync
  account gets 403 on `/api/inventory/stock`. The stock leg is a
  snapshot mirror only, so it now soft-skips with a note
  (`stockSkipped`) instead of failing the sync; menu pull stays
  fatal. Use an owner/manager sync account for the full pull.
- **Variant natural key**: a cloud variant may carry a different id
  than the local row for the same (item, name). Pull now lets the
  cloud price win on the local row matched by natural key (keeping
  the local id) before inserting genuinely new variants.
