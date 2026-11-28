-- Desktop Data Reset + Month Closing (Nov 29, 2026).
--
-- Owner: "ak setting ham ny add krni h data reset krny ki or us m
-- options hon kn kn sa data reset krna per day k hisb sy b or
-- totall b or category k hisb sy b... or month closing ka hisb b
-- ho... phr report b us his hisb sy bny per month k hisb sy".
--
-- Two new tables for the desktop-only Settings features (the API
-- routes + cards are injected at build time by
-- scripts/patch-data-reset.mjs; live never sees them):
--
--   data_reset_log  — one row per reset run: who, when, which
--                     categories, which range, how many rows each
--                     table lost, and the pg_dump backup file taken
--                     BEFORE the delete (the reset refuses to run
--                     when the backup fails).
--   month_closings  — one row per closed month: the frozen month
--                     summary (orders, sales, payments by method,
--                     expenses, stock, khata opening/closing).
--                     Data Reset refuses to touch a closed month.
--
-- Also: the reset runs as pos_app (RLS, like every app query) and
-- three money tables never granted DELETE to pos_app — grant it
-- here (desktop-only database; live grants are untouched).
--
-- Plus (owner, Nov 29 2026 — Candela-style rate change): a
-- per-item "Allow Price Change" flag. The Classic bill grid's
-- Rate cell is editable ONLY for items with this flag ON; every
-- other item refuses with "You are not allowed to change the
-- price of this product". Default OFF for every existing item.
--
-- Numbered 902 so it always applies after every POS migration
-- (and after 900 parity + 901 demand time); idempotent guards.

CREATE TABLE IF NOT EXISTS data_reset_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  actor_user_id uuid,
  actor_name text,
  categories text[] NOT NULL,
  range_kind text NOT NULL,
  range_from date,
  range_to date,
  deleted_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  backup_file text,
  protected_months text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS month_closings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  month text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, month)
);

ALTER TABLE data_reset_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_tenant_isolation ON data_reset_log;
CREATE POLICY tenants_tenant_isolation ON data_reset_log USING ((tenant_id = (current_setting('app.tenant_id'::text, true))::uuid));
GRANT SELECT, INSERT ON TABLE data_reset_log TO pos_app;

ALTER TABLE month_closings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_tenant_isolation ON month_closings;
CREATE POLICY tenants_tenant_isolation ON month_closings USING ((tenant_id = (current_setting('app.tenant_id'::text, true))::uuid));
GRANT SELECT, INSERT ON TABLE month_closings TO pos_app;

-- The reset deletes till money rows directly as pos_app; these
-- three tables were created without a DELETE grant.
GRANT DELETE ON TABLE till_expenses TO pos_app;
GRANT DELETE ON TABLE till_receipts TO pos_app;
GRANT DELETE ON TABLE rider_payments TO pos_app;

-- Candela-style per-product price-change gate (desktop Classic
-- grid Rate cell). Existing items default to NOT allowed.
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS allow_price_change boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (902, 'Desktop data reset + month closing: data_reset_log, month_closings, DELETE grants for till money tables; menu_items.allow_price_change')
ON CONFLICT (version) DO NOTHING;
