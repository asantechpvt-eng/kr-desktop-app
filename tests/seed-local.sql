-- KKR Desktop local seed — LOCAL-ONLY test data, never staging/live.
-- Fixed UUIDs so the drive script can reference them. Idempotent
-- (ON CONFLICT DO NOTHING) — safe to re-run.
-- Variables: :pw = bcrypt(password 'LocalOwner123!'), :pin = bcrypt(PIN '1234').

INSERT INTO tenants (id, name, slug, status) VALUES
  ('11111111-1111-1111-1111-111111111111', 'KKR Desktop Local', 'kkr-desktop-local', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO branches (id, tenant_id, name) VALUES
  ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'Main Branch')
ON CONFLICT (id) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('33333333-3333-3333-3333-333333333333', '11111111-1111-1111-1111-111111111111', 'owner', '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone) VALUES
  ('44444444-4444-4444-4444-444444444444', '11111111-1111-1111-1111-111111111111',
   '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333',
   'Local Owner', 'owner@local.test', '03000000000')
ON CONFLICT (id) DO NOTHING;

INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('44444444-4444-4444-4444-444444444444', '11111111-1111-1111-1111-111111111111', :'pw', :'pin')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO tenant_settings (tenant_id) VALUES
  ('11111111-1111-1111-1111-111111111111')
ON CONFLICT (tenant_id) DO NOTHING;

INSERT INTO tax_profiles (id, tenant_id, name, rate_percent, is_default) VALUES
  ('88888888-8888-8888-8888-888888888888', '11111111-1111-1111-1111-111111111111', 'GST', 18.000, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO service_charges (id, tenant_id, name, charge_type, value_percent, applies_to) VALUES
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111',
   'Service Charge', 'percent', 8.000, 'dine_in')
ON CONFLICT (id) DO NOTHING;

INSERT INTO payment_methods (id, tenant_id, name, type, sort_order) VALUES
  ('99999999-9999-9999-9999-999999999999', '11111111-1111-1111-1111-111111111111', 'Cash', 'cash', 1),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'Card', 'card', 2)
ON CONFLICT (id) DO NOTHING;

INSERT INTO menu_categories (id, tenant_id, name) VALUES
  ('55555555-5555-5555-5555-555555555555', '11111111-1111-1111-1111-111111111111', 'Test Food')
ON CONFLICT (id) DO NOTHING;

INSERT INTO menu_items (id, tenant_id, category_id, name, price_paisa, tax_profile_id) VALUES
  ('66666666-6666-6666-6666-666666666666', '11111111-1111-1111-1111-111111111111',
   '55555555-5555-5555-5555-555555555555', 'Test Chicken Karahi', 50000,
   '88888888-8888-8888-8888-888888888888'),
  ('77777777-7777-7777-7777-777777777777', '11111111-1111-1111-1111-111111111111',
   '55555555-5555-5555-5555-555555555555', 'Test Naan', 5000,
   '88888888-8888-8888-8888-888888888888')
ON CONFLICT (id) DO NOTHING;

-- Walk-in test customer (pay requires a customer on the order).
INSERT INTO customers (id, tenant_id, name, phone) VALUES
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', '11111111-1111-1111-1111-111111111111',
   'Test Walk-in', '03000000001')
ON CONFLICT (id) DO NOTHING;
