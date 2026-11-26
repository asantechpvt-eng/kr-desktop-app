-- KKR Desktop local seed extension, part 2 — LOCAL-ONLY test data, never staging/live.
-- Master data the part-2 accounting drive needs: the non-cash/card
-- payment methods (credit / owner khata / entertainment / staff self /
-- wallet), the two reserved khata customers, a rider + a waiter user,
-- and a nonzero per-order rider fee. Fixed UUIDs, idempotent
-- (ON CONFLICT DO NOTHING) — safe to re-run.
-- Tenant 11111111-1111-1111-1111-111111111111, branch
-- 22222222-2222-2222-2222-222222222222 (see tests/seed-local.sql).

INSERT INTO payment_methods (id, tenant_id, name, type, sort_order, is_credit, is_owner_khata, is_restaurant_khata, is_staff_self) VALUES
  ('b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1', '11111111-1111-1111-1111-111111111111', 'Credit', 'other', 3, true, false, false, false),
  ('b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2', '11111111-1111-1111-1111-111111111111', 'Owner Khata', 'other', 4, true, true, false, false),
  ('b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3', '11111111-1111-1111-1111-111111111111', 'Entertainment', 'other', 5, true, false, true, false),
  ('b4b4b4b4-b4b4-b4b4-b4b4-b4b4b4b4b4b4', '11111111-1111-1111-1111-111111111111', 'Staff Self Order', 'other', 6, false, false, false, true),
  ('b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5', '11111111-1111-1111-1111-111111111111', 'Wallet', 'wallet', 7, false, false, false, false)
ON CONFLICT (id) DO NOTHING;

-- Reserved khata customers (one per tenant each, enforced by partial
-- unique indexes). Phone values are local-test placeholders.
INSERT INTO customers (id, tenant_id, name, phone, is_owner_khata, is_restaurant_khata) VALUES
  ('c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1', '11111111-1111-1111-1111-111111111111', 'Owner Khata', '03000000001', true, false),
  ('c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c2c2', '11111111-1111-1111-1111-111111111111', 'Restaurant Khata', '03000000002', false, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('d1d1d1d1-d1d1-d1d1-d1d1-d1d1d1d1d1d1', '11111111-1111-1111-1111-111111111111', 'rider', '{}'::jsonb),
  ('d2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2', '11111111-1111-1111-1111-111111111111', 'waiter', '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone) VALUES
  ('e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1', '11111111-1111-1111-1111-111111111111',
   '22222222-2222-2222-2222-222222222222', 'd1d1d1d1-d1d1-d1d1-d1d1-d1d1d1d1d1d1',
   'Local Rider', 'rider@local.test', '03000000003'),
  ('e2e2e2e2-e2e2-e2e2-e2e2-e2e2e2e2e2e2', '11111111-1111-1111-1111-111111111111',
   '22222222-2222-2222-2222-222222222222', 'd2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2',
   'Local Waiter', 'waiter@local.test', '03000000004')
ON CONFLICT (id) DO NOTHING;

-- Credit pay requires the customer's NORMALIZED Pakistani mobile
-- (pay route checks phone_normalized, not phone): the base seed sets
-- phone '03000000001' but leaves phone_normalized NULL, so a credit
-- sale on the walk-in was refused 400 (CREDIT_PERSON_MOBILE_REQUIRED).
UPDATE customers SET phone_normalized = '03000000001'
 WHERE id = 'cccccccc-cccc-cccc-cccc-cccccccccccc' AND phone_normalized IS NULL;

-- Per-order rider fee Rs 50 (5,000 paisa) — the fee the rider keeps
-- out of COD cash, settled per rider-day. Was 0 in the base seed.
UPDATE tenant_settings SET rider_fee_paisa = 5000
 WHERE tenant_id = '11111111-1111-1111-1111-111111111111';
