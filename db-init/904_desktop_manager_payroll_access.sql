-- Desktop manager payroll/staff access (Dec 5, 2026).
--
-- Owner: Maroof Saab (the KKR general manager, literal "manager"
-- role) holds COMPLETE access to salary management, payroll and
-- staff — including adding and deleting employees in Payroll &
-- HR. POS migration 153 writes the same grant on every tenant,
-- and the Nov 27 live-copy seed already carries manager=true rows
-- for these features; this desktop migration re-asserts the grant
-- in the DESKTOP database only (live is untouched) so the till's
-- local DB matches the owner's order regardless of which seed or
-- migration path provisioned it. One-time: this migration runs
-- once (schema-version tracked), so the owner can still change
-- any toggle later in Settings → Roles & Access and it will stick.
--
-- Numbered 904 so it always applies after every POS migration
-- (and after 900 parity + 901 demand time + 902 reset/closing +
-- 903 demands read roles); idempotent upsert. Nothing outside
-- salary / payroll / staff is widened: finance.accounting (the
-- books) stays owner + accountant, and no other role changes.

INSERT INTO role_permissions (tenant_id, role, feature_key, allowed, updated_by, updated_at)
SELECT t.id, 'manager', f.feature_key, true, NULL, now()
FROM tenants t
CROSS JOIN (VALUES
  ('finance.payroll'),
  ('finance.salary_others'),
  ('people.leave_decide'),
  ('people.attendance_manage'),
  ('people.staff_directory'),
  ('people.rider_list')
) AS f(feature_key)
ON CONFLICT (tenant_id, role, feature_key)
DO UPDATE SET allowed = true, updated_at = now();

INSERT INTO _meta.schema_version (version, description)
VALUES (904, 'Desktop manager payroll/staff access: role_permissions grants the literal manager role finance.payroll, finance.salary_others, people.leave_decide, people.attendance_manage, people.staff_directory, people.rider_list on every tenant (owner, Dec 5 2026)')
ON CONFLICT (version) DO NOTHING;
