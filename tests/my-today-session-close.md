# My Today + Session-Close Accounting Check — KKR Desktop (LOCAL ONLY)

**Date:** 2026-11-25. **Scope:** POS Next.js standalone server on
http://127.0.0.1:3100 against LOCAL Postgres `kkr_desktop_local`
(cluster 16/main). No staging/live contact. No browser — API + direct
Postgres comparison, to the paisa.

## Environment finding (important)

The running server did NOT serve current code when this check started:
the standalone build (`apps/app/.next/standalone`) was dated
**2026-10-25** — it predates the `/api/till/sessions/live` route
(commit 2eca1fa2, Nov 6) and all session-summary changes since Oct 25
(Nov 17 close-dialog counts, Nov 19 service-charges NET, etc.).
The local-proof.md claim that it "serves HEAD c4c292f3 behaviour" was
wrong. The Oct 25 build was backed up to
`local/standalone-oct25-backup/` (110M), the old server stopped by PID,
`npm ci` re-run at the repo root (root node_modules had a partial
`next` install — `next build` failed with MODULE_NOT_FOUND first), and
a fresh `next build` of HEAD `c4c292f3` was run
(log `tests/rebuild-c4c292f3.log`). The checks below ran against the
fresh build only.

## Method

- Sign in as `owner@local.test` + PIN 1234 (local test values).
- Read the session summary from `GET /api/till/sessions/[id]` — the
  same summary the My Today panel and the close dialog read
  (`TillApp.tsx`: `myTodayBase = summary`, close dialog via
  `refreshSummary`). Re-fetch after each step, no page reload.
- Compare EVERY figure against independent SQL in
  `tests/my-today-check.sql` (written from the owner's accounting
  rules, NOT from the app's `lib/till.ts`):
  paid gross = sum(grand_total) of paid orders; buckets partition
  payments on paid orders exactly once (owner → credit → cash/card →
  staff → other; entertainment pulled out of credit); partial refunds
  of still-paid orders net their bucket; refunds of no-longer-paid
  orders add back to gross_paid_during; expected ("Cash you should
  have") = opening float + net cash − till expenses (confirmed +
  recorded) − rider fees kept + wasooli + till receipts (confirmed +
  recorded).
- Rider-fee path is NOT covered: the session holds no delivery orders
  and no rider assignments (asserted in the drive); rider fees = 0 is
  only valid under that scope.

## Baseline (before this drive — fresh DB after runtime-refresh rebuild)

The runtime restart mid-task had uninstalled PostgreSQL entirely
(binaries, data dir, `postgres` user — the known Nov 12 lesson), so
the local DB was rebuilt from scratch: apt `postgresql-16` (stalling
mirror removed from `ubuntu.sources` again), cluster 16/main, DB
`kkr_desktop_local`, roles recreated, all 136 migrations re-applied
(136 applied, 0 skipped, max version 148), seed re-run. Fresh DB:
0 orders, 0 sessions. Baseline figures below are the fresh session
(float Rs 500.00).

## Drive results — 122/122 PASS (run 2; run 1 was 119/121, both
failures were script-assertion bugs, not app bugs — see notes)

Drive: `tests/my-today-session-close.mjs` (log
`tests/my-today-session-close.log`). Two identical runs; figures per
run (each run opened its own fresh session):

| Step | API summary (= My Today panel + close dialog source) | Direct DB | Match |
|---|---|---|---|
| Baseline (fresh session, float Rs 500) | paid 0, open 0, gross 0, expected 50,000 | same | PASS |
| Dine-in 2× Karahi + 2× Naan, CARD pay | paid 1, gross 140,184 (Rs 1,401.84); subtotal 110,000 + service 8,800 (8% dine-in) + GST 21,384; card 140,184; cash 0; service charges 8,800; expected 50,000 (no cash yet) | same | PASS |
| Takeaway 1× Karahi + 1× Naan, CASH pay | paid 2, gross 205,084 (Rs 2,050.84); cash 64,900; card 140,184; service 8,800; type split dine-in 140,184 / takeaway 64,900; expected 114,900 (float 50,000 + cash 64,900) | same | PASS |
| Void unpaid 1× Naan order (Rs 59.00) | paid 2, voided 1, voids 1 · 5,900; gross unchanged 205,084; expected unchanged 114,900 | same | PASS |
| Close readiness | `{open_orders: [], unsettled_riders: [], owner_orders: []}` — no blockers | — | PASS |
| POST close, blind = expected 114,900 | 200; session `closed`, `expected_paisa` 114,900, `blind_count_paisa` 114,900, **`variance_paisa` 0**; DB row confirms closed | same | PASS |

Per-field comparison (23 fields × 4 snapshots: counts paid/open/held/
voided/refunded, gross, cash/card/credit/owner/entertainment/other/
staff buckets, cash_bucket, service charges, discounts, delivery fees,
voids/refunds + amounts, gross_paid_during, expected, type_breakdown,
payments_by_method, rider-scope guard, buckets-sum == gross_paid_during)
— every field matched the DB to the paisa at every snapshot, re-fetched
with no page reload (instant update proven at the API level).

Final DB census (both runs): orders 6 (paid 4, voided 2),
paid gross 410,168 = 2 × 205,084; service 17,600 = 2 × 8,800;
payments 4, total 410,168 = paid gross; sessions 2, both closed;
voids 2, total 11,800 = 2 × 5,900; expected sum 229,800 = 2 × 114,900;
variance sum **0**.

Notes:
- Run 1 (119/121): FAIL 1 was the live-endpoint assertion — the live
  route returns `{sessions: [{session: {...}, summary, ...}]}` and the
  script read `sessions[0].id` instead of `sessions[0].session.id`
  (status was 200, n=1 — the session WAS listed). FAIL 2 was the
  readiness assertion — the real shape is
  `{open_orders, unsettled_riders, owner_orders}` (all empty = clear),
  not `canClose`/`blocked`. Both fixed in the script; run 2 is clean.
- The close response carries `variance_paisa` nested under
  `session` (`session.variance_paisa`), not top-level.
- Dine-in service charge: 8% of subtotal (8,800 on 110,000); GST 18%
  applied on subtotal + service (21,384 on 118,800) — figures read from
  the API/DB, never assumed.
- NOT covered: rider-fee path (no delivery orders / rider assignments
  in the session — asserted; fees = 0 valid only under that scope);
  refunds/partial refunds (no refund in this drive — the SQL nets
  partial-refund allocations, but no live refund row exercised it);
  till expenses / receipts / wasooli (all 0 here — the SQL sums them,
  but no live row exercised them); credit/owner/entertainment/staff
  buckets (all 0 here — bucket partition proven only for cash/card);
  the browser UI rendering of My Today / close dialog (API data source
  verified; TillApp derives My Today from this same summary in code).

## Verdict

**PASS — My Today and session-close accounting are correct to the
paisa on the local desktop proof build (HEAD c4c292f3, fresh standalone
build).** Every figure the My Today panel and the close dialog show
comes from `GET /api/till/sessions/[id]` (`sessionSummary`) and matches
direct Postgres queries at baseline, after a dine-in card pay, after a
takeaway cash pay, and after a void — with instant re-fetch (no reload)
and a zero-variance close. Gaps are the uncovered paths listed above
(rider fees, refunds, expenses/receipts/wasooli, non-cash/card buckets,
browser rendering) — none failed; they were not exercised.
