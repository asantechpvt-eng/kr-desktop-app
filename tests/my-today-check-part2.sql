-- My Today / session-close independent check, PART 2 — LOCAL desktop DB only.
-- Extends tests/my-today-check.sql with the paths part 1 did not cover:
-- rider fees kept (per-delivered-order attribution, mirroring
-- lib/session-rider-fees.ts: settled settlements only, distinct
-- delivered assignments of THIS session's non-voided orders, × the
-- settlement's stored per-order fee), wasooli / till expenses /
-- till receipts split by status, bucket order counts, and the
-- credit breakdown. Everything else is part 1's logic, unchanged:
--   paid gross = sum(grand_total) of paid orders in the session
--   buckets partition payments on paid orders exactly once:
--     owner (is_owner_khata) -> credit (is_credit, non-owner) -> cash/card
--     (snapshot type, non-credit non-owner) -> staff (is_staff_self) ->
--     other; entertainment (is_restaurant_khata) pulled out of credit.
--   partial refunds of still-paid orders net their bucket (allocations).
--   full refunds / refunds of no-longer-paid orders add back to
--   gross_paid_during. voids/refunds counted by kind.
--   expected ("Cash you should have") = opening float + net cash
--     - till expenses (confirmed + recorded) - rider fees kept
--     + wasooli + till receipts (confirmed + recorded).
-- Input: one session (:sid). Output: a single JSON row.
WITH s AS (SELECT * FROM till_sessions WHERE id = :'sid'),
paid AS (SELECT * FROM orders WHERE till_session_id = :'sid' AND status = 'paid'),
pay AS (
  SELECT p.*, o.status AS order_status
    FROM order_payments p JOIN orders o ON o.id = p.order_id
   WHERE o.till_session_id = :'sid'
),
pm AS (SELECT id, is_credit, is_owner_khata, is_restaurant_khata, is_staff_self FROM payment_methods),
bucket AS (
  SELECT
    COALESCE(sum(CASE WHEN COALESCE(m.is_owner_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS owner_p,
    COALESCE(sum(CASE WHEN COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS credit_p,
    COALESCE(sum(CASE WHEN p.method_type_snapshot='cash' AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS cash_p,
    COALESCE(sum(CASE WHEN p.method_type_snapshot='card' AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS card_p,
    COALESCE(sum(CASE WHEN COALESCE(m.is_staff_self,false) THEN p.amount_paisa ELSE 0 END),0)::int AS staff_p,
    COALESCE(sum(CASE WHEN NOT COALESCE(m.is_owner_khata,false) AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_staff_self,false) AND p.method_type_snapshot NOT IN ('cash','card') THEN p.amount_paisa ELSE 0 END),0)::int AS other_p,
    COALESCE(sum(CASE WHEN COALESCE(m.is_restaurant_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS ent_p,
    count(DISTINCT CASE WHEN COALESCE(m.is_owner_khata,false) THEN o.id END)::int AS owner_n,
    count(DISTINCT CASE WHEN COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN o.id END)::int AS credit_n,
    count(DISTINCT CASE WHEN p.method_type_snapshot='cash' AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN o.id END)::int AS cash_n,
    count(DISTINCT CASE WHEN p.method_type_snapshot='card' AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false) THEN o.id END)::int AS card_n,
    count(DISTINCT CASE WHEN COALESCE(m.is_staff_self,false) THEN o.id END)::int AS staff_n,
    count(DISTINCT CASE WHEN NOT COALESCE(m.is_owner_khata,false) AND NOT COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_staff_self,false) AND p.method_type_snapshot NOT IN ('cash','card') THEN o.id END)::int AS other_n,
    count(DISTINCT CASE WHEN COALESCE(m.is_restaurant_khata,false) THEN o.id END)::int AS ent_n
    FROM pay p LEFT JOIN pm m ON m.id = p.payment_method_id
    JOIN orders o ON o.id = p.order_id
   WHERE p.order_status = 'paid'
),
alloc AS (
  SELECT
    COALESCE(sum(CASE WHEN a->>'bucket'='cash' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS cash_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='card' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS card_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='credit' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS credit_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='owner' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS owner_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='entertainment' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS ent_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='other' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS other_a,
    COALESCE(sum(CASE WHEN a->>'bucket'='staff' THEN (a->>'amount_paisa')::int ELSE 0 END),0)::int AS staff_a
    FROM order_voids v JOIN orders o ON o.id = v.order_id,
         jsonb_array_elements(COALESCE(v.refund_allocations::jsonb, '[]'::jsonb)) a
   WHERE o.till_session_id = :'sid' AND v.kind = 'refund' AND o.status = 'paid'
),
voids AS (
  SELECT COALESCE(sum(CASE WHEN kind='void' THEN amount_paisa ELSE 0 END),0)::int AS voids_p,
         count(*) FILTER (WHERE kind='void')::int AS voids_n,
         COALESCE(sum(CASE WHEN kind='refund' THEN amount_paisa ELSE 0 END),0)::int AS refunds_p,
         count(*) FILTER (WHERE kind='refund')::int AS refunds_n,
         COALESCE(sum(CASE WHEN kind='refund' THEN amount_paisa ELSE 0 END) FILTER (WHERE EXISTS (SELECT 1 FROM orders o2 WHERE o2.id = order_voids.order_id AND o2.status <> 'paid')),0)::int AS addback_p
    FROM order_voids WHERE order_id IN (SELECT id FROM orders WHERE till_session_id = :'sid')
),
exp AS (
  SELECT COALESCE(sum(amount_paisa) FILTER (WHERE status='confirmed'),0)::int AS conf,
         COALESCE(sum(amount_paisa) FILTER (WHERE status='recorded'),0)::int AS rec
    FROM till_expenses WHERE till_session_id = :'sid'
),
rec AS (
  SELECT COALESCE(sum(amount_paisa) FILTER (WHERE status='confirmed'),0)::int AS conf,
         COALESCE(sum(amount_paisa) FILTER (WHERE status='recorded'),0)::int AS rec
    FROM till_receipts WHERE till_session_id = :'sid'
),
was AS (
  SELECT COALESCE(sum(amount_paisa),0)::int AS total
    FROM khata_entries WHERE till_session_id = :'sid' AND kind = 'payment'
),
-- Rider fees kept: settled settlements only; per rider + trading day,
-- the settlement's stored per-order fee × the DISTINCT delivered
-- assignments of THIS session's non-voided orders (lib/session-rider-fees.ts).
riderfees AS (
  SELECT COALESCE(sum(rs.rider_fee_paisa * d.n), 0)::int AS total
    FROM rider_settlements rs
    JOIN (
      SELECT a.rider_user_id, o.trading_day,
             count(DISTINCT a.order_id)::int AS n
        FROM delivery_assignments a
        JOIN orders o ON o.id = a.order_id
       WHERE o.till_session_id = :'sid'
         AND a.status = 'delivered'
         AND o.status <> 'voided'
       GROUP BY a.rider_user_id, o.trading_day
    ) d ON d.rider_user_id = rs.rider_user_id
       AND d.trading_day = rs.trading_day
   WHERE rs.branch_id = (SELECT branch_id FROM till_sessions WHERE id = :'sid')
     AND rs.status = 'settled'
),
tb AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object('type', type, 'orders', orders, 'amount_paisa', amount_paisa) ORDER BY amount_paisa DESC), '[]'::jsonb) AS arr
    FROM (SELECT type, count(*)::int AS orders, sum(grand_total_paisa)::int AS amount_paisa
            FROM paid GROUP BY type) t
),
pbm AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', name, 'type', type, 'amount_paisa', amount_paisa, 'payments', payments) ORDER BY amount_paisa DESC), '[]'::jsonb) AS arr
    FROM (SELECT method_name_snapshot AS name, method_type_snapshot AS type,
                 sum(amount_paisa)::int AS amount_paisa, count(*)::int AS payments
            FROM pay WHERE order_status = 'paid' GROUP BY 1, 2) t
),
cb AS (
  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', name, 'amount_paisa', amount_paisa, 'payments', payments) ORDER BY amount_paisa DESC), '[]'::jsonb) AS arr
    FROM (SELECT p.method_name_snapshot AS name,
                 sum(p.amount_paisa)::int AS amount_paisa, count(*)::int AS payments
            FROM pay p LEFT JOIN pm m ON m.id = p.payment_method_id
           WHERE p.order_status = 'paid'
             AND COALESCE(m.is_credit,false) AND NOT COALESCE(m.is_owner_khata,false)
             AND NOT COALESCE(m.is_restaurant_khata,false)
           GROUP BY 1) t
),
scope AS (
  SELECT (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND type = 'delivery') AS delivery_orders,
         (SELECT count(*)::int FROM delivery_assignments da JOIN orders o ON o.id = da.order_id WHERE o.till_session_id = :'sid') AS rider_assignments,
         (SELECT count(*)::int FROM delivery_assignments da JOIN orders o ON o.id = da.order_id WHERE o.till_session_id = :'sid' AND da.status = 'delivered') AS delivered_assignments,
         (SELECT count(*)::int FROM rider_settlements WHERE branch_id = (SELECT branch_id FROM till_sessions WHERE id = :'sid') AND status = 'settled') AS settlements
)
SELECT row_to_json(t) FROM (
  SELECT
    (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND status='paid') AS paid_orders,
    (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND status='open') AS open_orders,
    (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND status='held') AS held_orders,
    (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND status='voided') AS voided_orders,
    (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND status='refunded') AS refunded_orders,
    (SELECT COALESCE(sum(grand_total_paisa),0)::int FROM paid) AS gross_paisa,
    (SELECT cash_p - cash_a FROM bucket, alloc) AS cash_paisa,
    (SELECT card_p - card_a FROM bucket, alloc) AS card_paisa,
    (SELECT credit_p - credit_a - (ent_p - ent_a) FROM bucket, alloc) AS credit_paisa,
    (SELECT owner_p - owner_a FROM bucket, alloc) AS owner_paisa,
    (SELECT ent_p - ent_a FROM bucket, alloc) AS entertainment_paisa,
    (SELECT other_p - other_a FROM bucket, alloc) AS other_paisa,
    (SELECT staff_p - staff_a FROM bucket, alloc) AS staff_paisa,
    (SELECT cash_p - cash_a FROM bucket, alloc) AS cash_bucket_paisa,
    (SELECT COALESCE(sum(service_total_paisa),0)::int FROM paid) AS service_charges_paisa,
    (SELECT COALESCE(sum(discount_total_paisa),0)::int FROM paid) AS discounts_paisa,
    (SELECT COALESCE(sum(delivery_fee_paisa),0)::int FROM paid) AS delivery_fees_paisa,
    (SELECT voids_n FROM voids) AS voids,
    (SELECT voids_p FROM voids) AS voids_paisa,
    (SELECT refunds_n FROM voids) AS refunds,
    (SELECT refunds_p FROM voids) AS refunds_paisa,
    (SELECT (SELECT COALESCE(sum(grand_total_paisa),0)::int FROM paid) + addback_p FROM voids) AS gross_paid_during_paisa,
    (SELECT cash_a + card_a + credit_a + owner_a + ent_a + other_a + staff_a FROM alloc) AS partial_alloc_total_paisa,
    (SELECT addback_p FROM voids) AS refunds_addback_paisa,
    (SELECT opening_float_paisa FROM s) AS opening_float_paisa,
    (SELECT (SELECT opening_float_paisa FROM s)
            + (SELECT cash_p - cash_a FROM bucket, alloc)
            - (SELECT conf + rec FROM exp)
            - (SELECT total FROM riderfees)
            + (SELECT total FROM was)
            + (SELECT conf + rec FROM rec)) AS expected_paisa,
    (SELECT arr FROM tb) AS type_breakdown,
    (SELECT arr FROM pbm) AS payments_by_method,
    (SELECT arr FROM cb) AS credit_breakdown,
    (SELECT total FROM riderfees) AS rider_fees_kept_paisa,
    (SELECT total FROM was) AS wasooli_cash_paisa,
    (SELECT conf FROM exp) AS till_expenses_paisa,
    (SELECT rec FROM exp) AS till_expenses_recorded_paisa,
    (SELECT conf FROM rec) AS till_receipts_paisa,
    (SELECT rec FROM rec) AS till_receipts_recorded_paisa,
    (SELECT card_n FROM bucket) AS card_orders,
    (SELECT credit_n - ent_n FROM bucket) AS credit_orders,
    (SELECT owner_n FROM bucket) AS owner_orders,
    (SELECT ent_n FROM bucket) AS entertainment_orders,
    (SELECT other_n FROM bucket) AS other_orders,
    (SELECT staff_n FROM bucket) AS staff_orders,
    (SELECT delivery_orders FROM scope) AS delivery_orders,
    (SELECT rider_assignments FROM scope) AS rider_assignments,
    (SELECT delivered_assignments FROM scope) AS delivered_assignments,
    (SELECT settlements FROM scope) AS settlements
) t;
