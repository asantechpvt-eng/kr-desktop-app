# My Today + Session-Close Accounting Check, PART 2 — KKR Desktop (LOCAL ONLY)

**Date:** 2026-11-25. **Scope:** POS Next.js standalone server on
http://127.0.0.1:3100 (fresh HEAD `c4c292f3` build from part 1) against
LOCAL Postgres `kkr_desktop_local` (cluster 16/main). No staging/live
contact. No browser — API + direct Postgres comparison, to the paisa.

Part 1 (122/122) covered cash/card pays, a void, and a zero-variance
close. This drive covers the paths part 1 explicitly left unexercised:
refunds (partial + full), till expenses, till receipts, wasooli,
delivery + rider settle (rider fees kept), and the credit /
owner-khata / entertainment / staff-self / wallet payment buckets.

## Method

- Sign in as `owner@local.test` + PIN 1234 (local test values).
- Setup: `tests/seed-local-part2.sql` (idempotent) adds the extra
  payment methods (Credit, Owner Khata, Entertainment, Staff Self,
  Wallet), the two reserved khata customers, a rider + a waiter user,
  and sets the per-order rider fee to Rs 50 (5,000 paisa). It also
  sets the walk-in customer's `phone_normalized` — see finding 1.
- One fresh session (float Rs 500), one step at a time, re-fetching
  `GET /api/till/sessions/[id]` with NO page reload after each step.
- Every figure compared against independent SQL in
  `tests/my-today-check-part2.sql` (owner's rules, NOT `lib/till.ts`),
  extended from part 1 with the real rider-fee attribution
  (settled settlements only, distinct delivered assignments of THIS
  session's non-voided orders × the settlement's stored per-order
  fee — mirrors `lib/session-rider-fees.ts`), the expense/receipt
  status split, bucket order counts, and the credit breakdown.
- Close-readiness + POST close with blind = expected, variance 0.

## Drive results — 644/644 PASS (run 4; runs 1–3 found 4 issues,
## all fixed — see "Findings on the way")

Drive: `tests/my-today-session-close-part2.mjs` (log
`tests/my-today-session-close-part2.log`). One session, figures per
step (API summary = DB expected at every snapshot):

| Step | What happened | Key figures (Rs) |
|---|---|---|
| Baseline (fresh session, float Rs 500) | paid 0, expected 50,000 | expected 50,000 |
| Dine-in 2× Karahi + 2× Naan, CASH pay | paid 1, gross 1,401.84; service 88.00; card 0; cash 1,401.84 | expected 190,184 |
| Takeaway 1× Karahi, CREDIT pay (walk-in) | paid 2, gross 1,991.84; credit 590.00; credit_breakdown {Credit 590.00} | expected 190,184 (credit is not cash) |
| Wasooli Rs 150 on walk-in | khata payment linked to THIS session (DB-verified) | expected 205,184 |
| Takeaway 1× Naan, OWNER KHATA pay | paid 3, gross 2,050.84; owner 59.00 | expected 205,184 |
| Takeaway 1× Naan, ENTERTAINMENT pay | paid 4, gross 2,109.84; entertainment 59.00 | expected 205,184 |
| Takeaway 2× Naan, WALLET pay | paid 5, gross 2,227.84; other 118.00 | expected 205,184 |
| Staff self-order (waiter, 1× Naan) → confirm | paid 6, gross 2,286.84; staff 59.00, tender snapshot "Staff Self Order — Salary Deduction" | expected 205,184 |
| Partial refund: 1× Naan off dine-in CASH order (wastage) | order stays paid; refund Rs 63.72 nets the cash bucket (allocation stored: cash 6,372); refunds 1 · 6,372 | cash 1,338.12; gross unchanged 2,286.84 |
| Full refund: ALL of credit order (wastage) | order → refunded; credit 0; refunds 2 · 653.72; gross drops to 2,445.84; gross_paid_during stays 3,035.84 (59,000 add-back) | expected 198,812 |
| Delivery 1× Karahi + 1× Naan, fee Rs 100, CASH (COD) | paid 6 (again), gross 2,445.84; delivery fees 100.00; cash 2,087.12; type delivery 749.00 | expected 273,712 |
| Rider assign → picked_up → delivered | assignment row + transitions 200 (owner as dispatcher) | unchanged |
| Settle rider day | settlement: delivered 4 (day-scoped, see finding 4), fee 5,000/order, fees 20,000, COD 2,996.00; THIS session's rider_fees_kept 5,000 | expected 268,712 |
| Till expense Rs 200 + receipt Rs 300 (session-ops queue) | both landed 'recorded'; expense −200.00, receipt +300.00 | expected 278,712 |
| Close readiness | no blockers (open 0, unsettled riders 0) | — |
| POST close, blind = expected 278,712 | 200; session `closed`, **`variance_paisa` 0**; close confirms the recorded expense + receipt (DB: both 'confirmed'; close response tillExpenses 20,000 / tillReceipts 30,000) | expected 278,712 |

Final session figures (API = DB, to the paisa): paid 6, refunded 1,
gross 244,584, gross_paid_during 303,584, cash 208,712, credit 0,
owner 5,900, entertainment 5,900, other 11,800, staff 5,900,
service 8,800, delivery fees 10,000, refunds 2 · 65,372, voids 0,
rider fees kept 5,000, wasooli 15,000, expense recorded 20,000,
receipt recorded 30,000, expected 278,712.
Tie check (see finding 2): buckets 238,212 + partialAlloc 6,372 +
addBack 59,000 = gross_paid_during 303,584 ✓.

Per-field comparison (34 fields × 14 snapshots, incl. bucket order
counts, credit breakdown, payments-by-method, type breakdown, rider
scope) — every field matched the DB at every snapshot, re-fetched
with no page reload (instant update proven at the API level).

## Findings on the way (runs 1–3)

1. **Credit pay needs a NORMALIZED mobile (real app rule, not a
   bug).** Run 1's credit pay was refused 400
   `CREDIT_PERSON_MOBILE_REQUIRED`: the pay route checks
   `customers.phone_normalized`, and the base seed sets `phone`
   ('03000000001') but leaves `phone_normalized` NULL. Fixed in the
   part-2 seed (`UPDATE customers SET phone_normalized =
   '03000000001'`). Owner Khata / Entertainment / Staff Self are
   internal khata types and are NOT gated on a mobile (code comment
   in the pay route) — both paid fine without one.
2. **Buckets-sum invariant is wrong once a partial refund exists
   (my check, app correct).** A bare `buckets == gross_paid_during`
   fails after a partial refund of a still-paid order, because the
   refund nets the buckets while the order's full grand stays in
   gross. The app's own algebra (`lib/till.ts`,
   `close-totals.test.ts`) ties as: **buckets + partialAlloc +
   addBack == gross_paid_during**. The check now uses that; it
   passes at every snapshot.
3. **Map compares must be order-insensitive (my check).** The API
   and the SQL both order `payments_by_method` by amount DESC, but
   ties (several Rs 5,900 methods) break in different orders —
   identical entries, different sequence. All map compares now sort
   keys first.
4. **Rider settlements are DAY-scoped; rider-fees-kept is
   SESSION-scoped (app correct; my check assumed session scope).**
   `computeRiderDay` counts every delivered order of the rider +
   trading day across sessions, so after runs 1–4 the day total is
   4 deliveries / Rs 20,000 fees / Rs 2,996.00 COD — while each
   session's `rider_fees_kept_paisa` correctly counts only its own
   delivered order (Rs 5,000). The settlement check now computes
   the day total from the tables. Reopening a settled day (DELETE
   `/api/delivery/settlements`, owner) was exercised between runs
   and returns 200 with `reopened: true`.

## Observed behaviours (not defects)

- **Delivery fee is GST-exempt:** the delivery order (55,000 +
  10,000 fee) totals 74,900, i.e. GST 18% applies to the food
  subtotal only (64,900 + 10,000), not to the fee. Figures read
  from the API/DB, never assumed.
- **Partial-refund amount is pro-rata:** 1 Naan off the dine-in
  order refunds 6,372 = (5,000 + 8% service 400) × 1.18 GST.
- **Staff-self tender snapshot name:** the payment row snapshots
  the canonical name "Staff Self Order — Salary Deduction" (type
  `staff_self`); the method row keeps its seeded name. Both sides
  read the snapshot, so they agree.
- **Close gate works:** run 1's close was refused 409
  `SESSION_NOT_CLEAR` while the unpaid credit order was still open
  (the open order named in the response); after voiding it, the
  close went through with variance 0.

## Final DB census (all runs, local DB only)

Orders 34 (paid 28, refunded 3, voided 3); sessions 6, all closed,
variance sum **0**; settlements 1 (day total 4 deliveries, fees
20,000); till expenses 4, all confirmed; till receipts 4, all
confirmed; khata payments linked to a session 4.

## NOT covered

- Browser UI rendering of My Today / close dialog (API data source
  verified; TillApp derives My Today from this same summary).
- Card payments in this drive (covered in part 1: dine-in card pay
  matched to the paisa).
- Discounts, held orders, pool sales, Staff Advance tender
  (pool-sale only — no pool sale exists in this local DB).
- Multi-cashier sessions (the drive runs as the owner throughout;
  the wasooli link rule for "recorder's own session" was verified
  for the single-recorder case only).
- The rider-reopen path beyond the test reset between runs
  (DELETE settlement, 200, `reopened: true`).

## Verdict

**PASS — My Today and session-close accounting are correct to the
paisa on the local desktop proof build for every path part 1 left
open:** partial + full refunds (both algebra branches), till
expenses + receipts (recorded → confirmed at close), wasooli
linked to the session, delivery + rider settle with per-session
rider-fee attribution, and all five non-cash/card payment buckets
with no double counting — instant re-fetch (no reload) and a
zero-variance close. The four issues found in runs 1–3 were one
real app rule (credit mobile, working as designed) and three
check-side mistakes, all fixed and re-proven in run 4 (644/644).
