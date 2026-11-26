# KKR Desktop Sync Engine — README + POS sync contract

Node.js built-ins only (`node:fetch`, `node:fs`, `node:child_process`).
No npm dependencies. Run from `sync/`: `node sync.mjs [push|pull|full]`,
`node status.mjs`. `npm test` runs the mock integration test.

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
- **Push source — the local outbox file, not a direct DB query.**
  Justification: Node has no pg driver in built-ins, and an order
  lives across many tables (`orders`, `order_items`,
  `order_payments`, tickets, khata journals…) — the outbox op IS the
  canonical sale payload; the server re-derives every figure from it
  at sync time. Reading raw rows and re-assembling a sale would
  duplicate `lib/offline.ts` (2,429 lines) and drift from it. The
  local POS sidecar writes ops to `local/outbox.json` exactly as the
  browser till writes to localStorage. (Direct Postgres reads remain
  available via the `psql` CLI for backup only — see §4.)
- **Push flow**: `backup()` → split ops (sales → `/api/till/sync`,
  session → `/api/till/session-ops`, close last, clock-out last) →
  batches of ≤50 → apply per-op verdicts → rewrite outbox with only
  kept/failed ops, in original order.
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
`KKR_SYNC_STATE`, `KKR_SYNC_BACKUPS`, `KKR_SYNC_TAURI_STATE`,
`KKR_LOCAL_DB_*`, `KKR_LOCAL_TENANT_ID`,
`KKR_SYNC_COOKIE` / `KKR_SYNC_EMAIL` + `KKR_SYNC_PASSWORD`.
CLI: `node sync.mjs [push|pull|full] [--config path]`.

## 6. Files
- `sync.mjs` — CLI entry. `status.mjs` — last-synced stamp reader.
- `lib/config.mjs` — config + env. `lib/state.mjs` — state.json +
  Tauri sync-state file.
- `lib/outboxStore.mjs` — outbox file read/write, op split + batching.
- `lib/cloudClient.mjs` — login, fetch wrapper, verdict application.
- `lib/localStore.mjs` — local master-data apply (+ Postgres SQL gen
  and `applyPostgresPull()` execution).
- `lib/backup.mjs` — pg_dump / JSON snapshot + 7-retention.
- `lib/engine.mjs` — push/pull/full orchestration.
- `tests/mock-server.mjs`, `tests/run-sync-mock-test.mjs` — mock staging
  + integration tests (18 checks). Results: `tests/sync-mock-test.md`.
- `tests/run-sync-pg-test.mjs` — Postgres-path integration test
  (22 checks: real pull upserts, real pg_dump + restore, Tauri state
  file, till-wins). Results: `tests/sync-pg-test.md`.
  Needs the local server on :3100 (`tests/run-local-server.sh`).
- `STAGING-TEST.md` — checklist for the real staging run.
