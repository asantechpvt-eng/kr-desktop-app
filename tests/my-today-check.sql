-- My Today / session-close independent check — LOCAL desktop DB only.
-- Computes the expected session summary straight from the tables, using
-- the owner's accounting rules (NOT the app's lib/till.ts code), for one
-- session (:sid). Output: a single JSON row.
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
--   rider fees are computed as 0 here ONLY when the session holds no
--   delivery orders and no rider settlements (asserted separately in the
--   drive script); the rider-fee path is NOT covered by this check.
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
    COALESCE(sum(CASE WHEN COALESCE(m.is_restaurant_khata,false) THEN p.amount_paisa ELSE 0 END),0)::int AS ent_p
    FROM pay p LEFT JOIN pm m ON m.id = p.payment_method_id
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
scope AS (
  SELECT (SELECT count(*)::int FROM orders WHERE till_session_id = :'sid' AND type = 'delivery') AS delivery_orders,
         (SELECT count(*)::int FROM delivery_assignments da JOIN orders o ON o.id = da.order_id WHERE o.till_session_id = :'sid') AS rider_assignments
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
    (SELECT opening_float_paisa FROM s) AS opening_float_paisa,
    (SELECT (SELECT opening_float_paisa FROM s)
            + (SELECT cash_p - cash_a FROM bucket, alloc)
            - (SELECT conf + rec FROM exp)
            - 0  -- rider fees kept: 0 only when scope below is empty (asserted in drive)
            + (SELECT total FROM was)
            + (SELECT conf + rec FROM rec)) AS expected_paisa,
    (SELECT arr FROM tb) AS type_breakdown,
    (SELECT arr FROM pbm) AS payments_by_method,
    (SELECT delivery_orders FROM scope) AS delivery_orders,
    (SELECT rider_assignments FROM scope) AS rider_assignments
) t;
