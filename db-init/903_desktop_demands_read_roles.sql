-- Desktop demands visibility for all working roles (Nov 29, 2026).
--
-- Owner: "purchaser, owner ya manager, ya cashier jb b system on
-- kry to demand show ho jay" — when purchaser / owner / manager /
-- cashier logs in or opens the system, pending demands must show.
--
-- The KKR live copy seeded cashier inventory.demands_read=false,
-- so in the desktop database the cashier could not read the
-- demand book at all (and the sidebar hid the screen — the nav
-- side is scripts/patch-demands-all-roles.mjs). Flip the four
-- working roles to true in the DESKTOP database only (live is
-- untouched). One-time: this migration runs once (schema-version
-- tracked), so the owner can still change any toggle later in
-- Settings → Roles & Access and it will stick.
--
-- Numbered 903 so it always applies after every POS migration
-- (and after 900 parity + 901 demand time + 902 reset/closing);
-- idempotent upsert.

INSERT INTO role_permissions (tenant_id, role, feature_key, allowed, updated_by, updated_at)
SELECT t.id, r.role, 'inventory.demands_read', true, NULL, now()
FROM tenants t
CROSS JOIN (VALUES ('owner'), ('supervisor'), ('manager'), ('purchaser'), ('cashier')) AS r(role)
ON CONFLICT (tenant_id, role, feature_key)
DO UPDATE SET allowed = true, updated_at = now();

INSERT INTO _meta.schema_version (version, description)
VALUES (903, 'Desktop demands visibility: inventory.demands_read=true for owner/supervisor/manager/purchaser/cashier (owner, Nov 29 2026)')
ON CONFLICT (version) DO NOTHING;
