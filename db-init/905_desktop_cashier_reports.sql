-- Desktop cashier reads Reports (Dec 11, 2026).
--
-- Owner: the cashier must also see Reports (history, every report
-- with Today / Yesterday / Monthly / Custom date filters, figures
-- 100% from orders). POS migration 155 writes the same grant on
-- every tenant, and the registry default in
-- lib/role-permission-keys.ts now includes the cashier; this
-- desktop migration re-asserts the grant in the DESKTOP database
-- only (live is untouched) so the till's local DB matches the
-- owner's order regardless of which seed or migration path
-- provisioned it — the Nov 27 live-copy seed carries an explicit
-- cashier reports.view=false row, which this upsert flips. One-time:
-- this migration runs once (schema-version tracked), so the owner
-- can still change the toggle later in Settings → Roles & Access
-- and it will stick.
--
-- Numbered 905 so it always applies after every POS migration
-- (and after 900 parity + 901 demand time + 902 reset/closing +
-- 903 demands read roles + 904 manager payroll); idempotent
-- upsert. Read-only widening: every report route is a GET and the
-- PIN step stays; Theft Radar is NOT widened — its route gates
-- owner/supervisor/manager explicitly and its tab hides for the
-- cashier.

INSERT INTO role_permissions (tenant_id, role, feature_key, allowed, updated_by, updated_at)
SELECT t.id, 'cashier', 'reports.view', true, NULL, now()
FROM tenants t
ON CONFLICT (tenant_id, role, feature_key)
DO UPDATE SET allowed = true, updated_at = now();

INSERT INTO _meta.schema_version (version, description)
VALUES (905, 'Desktop cashier reads Reports: role_permissions grants the literal cashier role reports.view on every tenant (owner, Dec 11 2026)')
ON CONFLICT (version) DO NOTHING;
