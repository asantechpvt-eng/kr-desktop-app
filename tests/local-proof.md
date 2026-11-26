# KKR Desktop — Local proof (Leg B, Phase 2)

**Date:** 2026-11-25 ~08:45 PKT. **Result: ALL PASS (10/10 checks).**
**Scope:** POS Next.js standalone server on localhost:3100 against a LOCAL
Postgres (cluster 16/main, DB `kkr_desktop_local`), zero changes to the POS
repo. No staging/live contact anywhere in this proof.

## Environment

- PostgreSQL 16.15 installed via apt (Ubuntu archive; the PGDG key is
  broken). Cluster `16/main` on 5432, started with `pg_ctlcluster`.
- Database `kkr_desktop_local`, role `kkr_desktop` (superuser, migrations
  only), role `pos_app` (app connection — NOSUPERUSER, NOBYPASSRLS,
  production-faithful; 568 table grants from the migrations).
- Migrations: all 136 files `infra/db/init/*.sql` applied in numeric order
  with `psql -v ON_ERROR_STOP=1 -v pos_app_password=... -q -f` (the same
  invocation the VPS provision script uses). Script:
  `tests/run-migrations.sh` — resume-safe (skips versions already in
  `_meta.schema_version`), detached via nohup (the dev VM's runtime
  restarts killed two foreground runs; the detached run survived).
  Final: `MIGRATIONS DONE: 50 applied, 86 skipped, 136 total`,
  `max(version) = 148`. Log: `tests/migrations.log`.
- Seed: `tests/seed-local.sh` + `tests/seed-local.sql` (fixed UUIDs,
  idempotent). Tenant `KKR Desktop Local`, owner user
  `owner@local.test` (bcrypt password + PIN 1234), 2 menu items,
  Cash/Card methods, GST 18% default, 8% dine-in service charge.
  Local-only test values; secrets in `local/.env` (mode 600).
- Server: existing standalone build
  `apps/app/.next/standalone/apps/app/server.js` (no rebuild needed —
  it serves HEAD `c4c292f3` behaviour; `/login` 200 in 9s).
  Start: `tests/run-local-server.sh` (PID file, kill by PID only).
  Env: `DATABASE_URL_APP` (pos_app), `AUTH_SECRET` (generated),
  `PORT=3100`, `TZ=Asia/Karachi`. Realtime URL unset → realtime inert
  locally (expected; it is a separate sidecar on the VPS).
- RLS probe (provision-style): as `pos_app` with
  `app.tenant_id` set → `tenants = 1`. PASS.

## Drive (tests/local-proof.mjs) — run 2026-11-25 ~08:44 PKT

| # | Check | Result |
|---|---|---|
| 1 | login page 200 | PASS |
| 2 | bad login → 401 | PASS |
| 3 | login ok (owner@local.test) | PASS |
| 4 | session cookie set | PASS |
| 5 | PIN ok | PASS |
| 6 | till session open-or-reuse (409 reuse on re-run) | PASS |
| 7 | order create 201 — 2× Karahi Rs 500 + 4× Naan Rs 50 | PASS — grand_total_paisa=141600 (Rs 1,200 + 18% GST = Rs 1,416) |
| 8 | pay 200 (cash, full amount, customer attached at pay) | PASS |
| 9 | receipt 200 + paid + total | PASS |
| 10 | double-pay refused (400) | PASS |

**LOCAL PROOF: ALL PASS** (final run, order `4c26adf5…`, order_number 3).

## DB verification after the runs (psql, as superuser)

```
orders=3 paid=2 open=1
payments=2 total_paisa=283200   (= 2 × 141600 — exact)
order_items=6
```

## Two real app behaviours found (not bugs — the drive adapted)

1. **Pay requires a customer** (`CUSTOMER_REQUIRED`): an order rung
   without a customer cannot be paid until one is attached (at pay time,
   schema 050). The drive now seeds a walk-in customer and attaches it
   in the pay call.
2. **Session reuse:** a re-run gets 409 `SESSION_ALREADY_OPEN` with the
   open session id; the drive reuses it instead of failing.

## What this proves / does not prove

- PROVEN: the full POS runs on localhost with a local Postgres and zero
  repo changes — login, PIN, till session, order, pay, receipt, and the
  DB rows to match. The Node-sidecar leg of the desktop architecture
  works on Linux.
- NOT proven here: the Windows .exe itself (Tauri compile needs a
  Windows machine / GitHub Actions — see `docs/build-windows.md`); the
  bundled-Postgres-on-Windows sidecar (same code path as main.rs, but
  uncompiled); the sync engine against real staging (needs staging
  credentials — parent to supply); printing to a physical printer
  (receipt API returns the slip data; AsanPrint is a separate sidecar).
