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

-- KKR original staff (owner order Nov 27, 2026): all roles + users copied
-- from the live KKR tenant, password/PIN hashes included so staff log in
-- with their SAME live credentials. Idempotent; owner-changed credentials
-- are never overwritten (ON CONFLICT DO NOTHING).

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('35df4244-31df-5f06-b7e8-0834d0015696', '11111111-1111-1111-1111-111111111111', 'accountant', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('df9a0baa-53b7-57da-8593-2570392c40e0', '11111111-1111-1111-1111-111111111111', 'cashier', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('18a39ae0-a991-5853-99ed-bfcde1e10ebe', '11111111-1111-1111-1111-111111111111', 'kitchen', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('53ca0d1e-5ac9-5cf8-8655-d2cb8350ddc5', '11111111-1111-1111-1111-111111111111', 'manager', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('f062f534-6ce6-598f-8a0f-a6e2eddf3610', '11111111-1111-1111-1111-111111111111', 'owner', '{"all": true}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('afa1b043-cc64-56ef-be43-bc9dd3ebffa6', '11111111-1111-1111-1111-111111111111', 'purchaser', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('9190f3a1-bcbb-5f4c-be5d-311a93e1e483', '11111111-1111-1111-1111-111111111111', 'rider', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('da4923e1-3fab-5ff6-8e3b-a7888946c04a', '11111111-1111-1111-1111-111111111111', 'section_staff', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('80632cae-fc6a-53c8-87dc-eb019396421e', '11111111-1111-1111-1111-111111111111', 'supervisor', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO roles (id, tenant_id, name, permissions) VALUES
  ('be32bed6-23c0-59ca-ab84-a802198bc78d', '11111111-1111-1111-1111-111111111111', 'waiter', '{}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('6df1b2a4-63a1-53d8-81cb-a55b5debd31b', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'cashier'), 'ABDUL HANNAN', 'abdulhannan@kkrrestaurant.com', '03065119540', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('6df1b2a4-63a1-53d8-81cb-a55b5debd31b', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$pmSYnj3NpOTbVK2YwYxUi.hYWmhUHhjGDoKwADp6PHXm3Kk7nx0L2')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('5f67e004-8b15-55c8-964a-9692df0ea408', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'ABDULLAH MUSHTAQ', 'abdullahmushtaq@kkrrestaurant.com', '03281946537', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('5f67e004-8b15-55c8-964a-9692df0ea408', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$iXB1DsrqUlFFkrCcUzylwuww3KaC5gTHIO3MaL3U5.wezIA3h2PSG')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('47c14f9a-c3f7-5ff6-bd7a-af83bc4f6e32', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'rider'), 'ABDUL QADEER', 'abdulqadeer2@kkrrestaurant.com', '03057400417', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('47c14f9a-c3f7-5ff6-bd7a-af83bc4f6e32', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$Q3fUkB3MQG9Xjd3y65K7Eec1oOm.glA6jnrKuLFj5J6.uF08nK8Si')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('102927b2-aaa4-5573-85e1-303641679b76', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'ABDUL QADEER', 'abdulqadeer@kkrrestaurant.com', '03236496698', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('102927b2-aaa4-5573-85e1-303641679b76', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$5KMIRDkz5GlLUdX/Vn3uMeqpO3vmjyOImCQj5o9mLObISOLm9bOzK')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('0bdd2487-8028-5e7a-b283-d500d5af5aa4', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'ABDUL QADIR', 'abdulqadir@kkrrestaurant.com', '03054705856', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('0bdd2487-8028-5e7a-b283-d500d5af5aa4', '11111111-1111-1111-1111-111111111111', '$2b$10$J2u6efQKI0Nurz/bqChFY.2Sx2riXE7nM6cnc5FajbogtBndnbMCu', '$2b$10$IaSLjJTb9khiJIBwvyDBtu3QAmCoCm6TG4TrJBhCUa7FDc9WGrCxi')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('76148182-0192-55c3-a966-adde689f128d', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'waiter'), 'ABDUL SATTAR SAAB', 'abdulsattar@kkrrestaurant.com', '03019387034', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('76148182-0192-55c3-a966-adde689f128d', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$ZrkXDU8lj5115VtO5WMG/OlaPzXrEMzYrLJN4JBFYyH5v8k2SOXqi')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('59b56cca-6bc4-5e7f-aa96-f0535fbd359d', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'AJAZ HELPER', 'ajazhelper@kkrrestaurant.com', '03097052281', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('59b56cca-6bc4-5e7f-aa96-f0535fbd359d', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$W6XimjE4ag/aJROy9SGUK.RRpRucd4pGUgWIYKWyNnIGpACCtU016')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('272e0d66-4672-5d2a-bb6e-0e373d57e9f8', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'waiter'), 'ASIF SAAB', 'asif@kkrrestaurant.com', '03000933192', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('272e0d66-4672-5d2a-bb6e-0e373d57e9f8', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$z3l/X8n.CeBUOQbnsCGf/uDsKyned0eg4hGRwtredWTbCbIS/5O3u')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('9d8ea125-c2b6-5b73-9eee-6aeb0e35e0ba', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'ASIF FOODPICKER 1', 'asiffoodpicker@kkrrestaurant.com', '03021767045', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('9d8ea125-c2b6-5b73-9eee-6aeb0e35e0ba', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$vCHLuT5vdP4iIoazLUKCKuvpPW1Hs5HaWZA8myd4/AI5pLObnVjOK')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('a59a3002-f29d-53d8-8d79-0d9cff6da8af', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'ASIM', 'asim@kkrrestaurant.com', '03193401495', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('a59a3002-f29d-53d8-8d79-0d9cff6da8af', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$Lcpc8lrJxbNxug4Uts6Kc.tBYWC7wC1E8xv66YpnnrGm0Sno0VvLq')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('f56e9b5f-53d2-5c59-afd7-8223913a5dcb', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'BABA ASHIQ', 'babaashiq@kkrrestaurant.com', '03062050120', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('f56e9b5f-53d2-5c59-afd7-8223913a5dcb', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$9TbJD/TBaLNGolk84Y4Jie3pxfAmCuiBx85Ltz2hWUH2pHCHoLoLC')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('66547c0d-6201-5db7-a1b7-486f356860a3', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'CHACHA HASHIM', 'chachahashim@kkrrestaurant.com', '03086535632', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('66547c0d-6201-5db7-a1b7-486f356860a3', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$6.7P.PhT8kqVKhSdhXmSaONPlPsfF555deRZX8nYttoI9/w6JNwj6')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('f89bed72-bab6-56e6-9b2f-2ad67c8e496d', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'DILSHAD', 'dilshad2@kkrrestaurant.com', '03286783086', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('f89bed72-bab6-56e6-9b2f-2ad67c8e496d', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$iNxXizK.PsIsb3Xr3KJSPuf96MRWxqrIDj0OluAc/8km8FMqW4ctG')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('3763fdc8-8936-5f28-a785-a8c7c06a0ade', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'DILSHAD', 'dilshad@kkrrestaurant.com', '03057178269', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('3763fdc8-8936-5f28-a785-a8c7c06a0ade', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$PJNXQlI23osa/u5KEwuvB.7Yezy3zDUW.RkaY3YX/DaQXfWZQYoiq')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('7e50accb-d105-5c55-ab5d-64854031cf1c', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'FIDA HUSSAIN', 'fidahussain@kkrrestaurant.com', '03286722662', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('7e50accb-d105-5c55-ab5d-64854031cf1c', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$yNMvOTGVgbvK6hLVGGj0o.9d3eJRdtGe7cbjO6KkH46wLGaI7rUfu')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('7db82eb7-2e24-5bff-b222-ee62931bdeb4', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'HAFIZ MADNI', 'hafizmadni@kkrrestaurant.com', NULL, true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('7db82eb7-2e24-5bff-b222-ee62931bdeb4', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$vo4aaD7oM03T8KNlyg/9.OQ8Mfc3m9gwZmlF52HVOWlPk6uVsLuFO')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('d9deed2b-1443-54c7-ac19-af4fc4d7361b', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'HAJI ZULFIQAR', 'hajizulfiqar@kkrrestaurant.com', '03283806263', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('d9deed2b-1443-54c7-ac19-af4fc4d7361b', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$ywmn1wr6deWwbyhI315wkOzbZl7myMAd6FE9Nr3HPe6iklQIAGKnC')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('86c89f17-7f84-57c0-8853-e2ee244986c6', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'HASSAN', 'hassan@kkrrestaurant.com', '03123676718', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('86c89f17-7f84-57c0-8853-e2ee244986c6', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$1x95SKjGBNMBlBHZtN1YeO84SiMeH/RX7Aj20dgG/pW7Hs5I0.QSi')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('8ff5eeb0-3da7-5599-916e-ffd6011c73ce', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'HASSAN MALIK', 'hassanmalik@kkrrestaurant.com', '03035863185', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('8ff5eeb0-3da7-5599-916e-ffd6011c73ce', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$poByVHz0vyb947Td1kpj3u6Zj2N2jbaO9HrTUMI2cZieB2mwOjT.a')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('750b1663-a0e4-560b-b6db-125ca9aefe2b', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'HASSAN SHAH', 'hassanshah@kkrrestaurant.com', '03297574801', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('750b1663-a0e4-560b-b6db-125ca9aefe2b', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$SolYfc/RR8QnELGD9CWMCeBUBNcZg3Xh7A1Jgx7uINWUL4LAxoQ3q')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('596181da-26e9-55d0-b1cc-c7900f7f0ed1', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'ISMAIL', 'ismail@kkrrestaurant.com', '03058828640', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('596181da-26e9-55d0-b1cc-c7900f7f0ed1', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$WSLsoAuOz0sFzt.Rk2eoPe94LdcCH0p6amumjih8BuR4t2lkFDs7i')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('8f19e5e7-0b40-5ddc-9f31-e0228107e331', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'owner'), 'kazimkhan', 'kazimkhan@kkrrestaurant.com', NULL, true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('8f19e5e7-0b40-5ddc-9f31-e0228107e331', '11111111-1111-1111-1111-111111111111', '$2b$10$VZA4hASCQ91eiLMM4/rwcuzUEv3g7OJr1fIoGuK3V1yUAdlShM3Ki', '$2b$10$wDmUz1lrtN5i98dcIpl2WelqJKmm8.huLmUpZF8WkCkB8R0.atX9S')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('4f898f4d-fa63-5704-bcbb-ed35bcf47c60', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'KHAN MUHAMMAD', 'khanmuhammad@kkrrestaurant.com', '03272397314', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('4f898f4d-fa63-5704-bcbb-ed35bcf47c60', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$G4sVKPOg4Jg5KeyCRYOMNuCzK7USchDYwnBVChnfYHHdIYn93yl7u')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('040936e7-ba20-5db7-8c6b-a89b0b1c9b63', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'M. AHMAD', 'mahmad@kkrrestaurant.com', '03023346206', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('040936e7-ba20-5db7-8c6b-a89b0b1c9b63', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$yLIvW81QylMS9.IjnbDhU.reVZgXUXre9btQbdSP108Ws0yx0yGL.')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('a753c2f2-5674-5d5d-a5bf-098916c12e46', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'M. AJMAL', 'majmal@kkrrestaurant.com', '03231138690', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('a753c2f2-5674-5d5d-a5bf-098916c12e46', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$zlTq.8mli7R5.p2ug6nT2eggjd1GUG6viU4yPDBN.dfY5JG9KxyX.')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('f224a9d8-3e2d-5c9b-b031-6cb5b2b925d8', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'manager'), 'MAROOF SAAB', 'maroof@kkrrestaurant.com', '03056806550', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('f224a9d8-3e2d-5c9b-b031-6cb5b2b925d8', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$F0zKPAxTWcL7Wur0uNKBiexxj7GHEiYBYSou0Nkr5nY0wNOvguwR2')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('6b20c746-39ac-5520-a3b4-1158c87be2f5', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'M. ASGHAR', 'masghar@kkrrestaurant.com', '03068068830', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('6b20c746-39ac-5520-a3b4-1158c87be2f5', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$DZPK8TGrl36fh/MMgzCxdutOoQ83j1TCRr.6Kvyw..MmFowpZ2qeq')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('077c0868-77db-54ff-b808-1a032d16eb5b', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'M.ASIF JUTT', 'masifjutt@kkrrestaurant.com', '03401245100', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('077c0868-77db-54ff-b808-1a032d16eb5b', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$gz4lNSNBWOX.xHGjokIYreic8grfRor7WTxxjaAUXKuO.PjdkSJ1.')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('dbcc5ab7-3a1f-5439-90e3-87b86cc9f524', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'MEER GALIB', 'meergalib@kkrrestaurant.com', '03262198928', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('dbcc5ab7-3a1f-5439-90e3-87b86cc9f524', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$l6pvmgYxy9IPumAIRXtMc.heMK6pb7dg0bcQjXyNPgSZDPLCZM/0q')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('7037b2c5-5141-5cde-9573-addce61cd9a4', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'waiter'), 'MEHRAJ SAAB', 'mehraj@kkrrestaurant.com', '03051072711', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('7037b2c5-5141-5cde-9573-addce61cd9a4', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$VB6OAnAKTRp3K8Jk/9wmUeFGRi3IvjXEjtNquhN5XtoIQwHbgeyHO')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('7a589c70-f6bf-58b6-9584-2529a723cc57', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'M. MUZZAMIL', 'mmuzzamil@kkrrestaurant.com', '03088669499', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('7a589c70-f6bf-58b6-9584-2529a723cc57', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$50QLtcJAWkMWu04btZe5T.GQ3fZUv5E4SpAqY29aR28dezDWoNQ2i')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('1c2fc350-fe2b-516a-a2bb-236db8011e9e', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'waiter'), 'MUBASHIR SAAB', 'mubashir@kkrrestaurant.com', '03054711339', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('1c2fc350-fe2b-516a-a2bb-236db8011e9e', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$IUF3nhkpHE74vf0dt6W18OnAnV9IBlD82/E4qPq6tayM.oH9xS2jG')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('fa1b6b63-b409-5a1d-a9c5-989d6a847077', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'MUZAMIL SHAREEF', 'muzamilshareef@kkrrestaurant.com', '03023457054', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('fa1b6b63-b409-5a1d-a9c5-989d6a847077', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$mMHS1Mtd0INJzHwraU.5AuhvfBkppHGjLtm7Ov2Ge9ZdSDmGKTW4K')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('507f6836-134a-55a2-a4db-e9248fee6520', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'NASIR', 'nasir@kkrrestaurant.com', '03095804686', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('507f6836-134a-55a2-a4db-e9248fee6520', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$V70BOSZYTgrK0A31B0g37eoJ0mBRZt86eJrkLuIe546kEaG4JyiI6')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('e5e41aed-4f34-5993-ba7c-3ac17b642d0b', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'PERVAIZ', 'pervaiz@kkrrestaurant.com', '03012147711', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('e5e41aed-4f34-5993-ba7c-3ac17b642d0b', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$zQd6FGjHOSgXbDYezAnBauxlZpctigpyl5YF772o65xvtI4M0e7Xi')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('b8013212-d72a-53fd-864b-153dbb72e0a0', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'RANA DILSHAD', 'ranadilshad@kkrrestaurant.com', '03085618496', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('b8013212-d72a-53fd-864b-153dbb72e0a0', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$LiV4Lj1Yvv2/3hVT5O9pHuV23dbaMwKdfKzJ2aOeHS35W2M1AIJKC')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('6cd5ccfc-a285-5ff7-95be-df2a48188faa', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'SABIR', 'sabir@kkrrestaurant.com', '03217422893', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('6cd5ccfc-a285-5ff7-95be-df2a48188faa', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$kKCxTJeeHPjYDglLu2tGV.3lXm4geNosSdo/Axsxkhk2uxVWNgcKG')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('45bbb1e9-eab9-56c3-91f6-7665568ad9f1', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'SAJJAD', 'sajjad@kkrrestaurant.com', '03238023904', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('45bbb1e9-eab9-56c3-91f6-7665568ad9f1', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$.40nav/wtvfWzfa7C8qj.u8Eb/KvlH5rcBno2e5TWnqMdhcK08aa2')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('33bfb6aa-c6dc-522e-96e0-d4d8dbd90fc4', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'SHAKIR ULLAH', 'shakirullah@kkrrestaurant.com', '03403227568', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('33bfb6aa-c6dc-522e-96e0-d4d8dbd90fc4', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$m9e6zZQ.kOjEisFSxOLvruSfC1wSJMIImuPqCHwJf2x9WCLgUpaiO')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('45cc9a20-42ec-5851-bcf1-db27bdad610d', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', NULL, 'WAQAS', 'waqas@kkrrestaurant.com', '03098211214', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('45cc9a20-42ec-5851-bcf1-db27bdad610d', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$QustATQDeF9kelZ0YM5LlOfRT3cg6JlsGFNUW/jbsjg3JGm2oUfbK')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO users (id, tenant_id, branch_id, role_id, full_name, email, phone, is_active) VALUES
  ('a76817d0-565c-5254-9fa6-fc34ad34227d', '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', (SELECT id FROM roles WHERE tenant_id = '11111111-1111-1111-1111-111111111111' AND name = 'section_staff'), 'ZUHAIB SHAH', 'zuhaibshah@kkrrestaurant.com', '03274209514', true)
ON CONFLICT (id) DO NOTHING;
INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES
  ('a76817d0-565c-5254-9fa6-fc34ad34227d', '11111111-1111-1111-1111-111111111111', '$2b$10$3zMJmYSHBCH1Q4gzMc5X/uFlcgfX/mqAQ9d2haH6t3boOMclLVd.W', '$2b$10$LnTez9BgVGk30nLnwMulY.nIoNcXFTADY2VK/VHdhUVQszy9QqyrK')
ON CONFLICT (user_id) DO NOTHING;
