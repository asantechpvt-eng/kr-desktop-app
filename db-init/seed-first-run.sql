-- KKR Desktop POS — first-run seed (bundled in the installer).
-- Applied by the desktop shell on every start AFTER the numbered
-- migrations; idempotent (ON CONFLICT DO NOTHING), so re-runs are safe
-- and owner-changed credentials/settings are never overwritten.
-- Variables: :pw = bcrypt(initial owner password), :pin = bcrypt(initial PIN).
-- Initial login (owner must change after first login):
--   email owner@kkr.local — password/PIN told to the owner at install time.
-- Fixed UUIDs (fresh single-tenant install; same scheme as the local proof).

INSERT INTO tenants (id, name, slug, status) VALUES
  ('11111111-1111-1111-1111-111111111111', 'Kazim Khan Restaurant', 'kkr', 'active')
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
   'Owner', 'owner@kkr.local', '03000000000')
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
