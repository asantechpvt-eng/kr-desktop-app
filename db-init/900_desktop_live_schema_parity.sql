-- Desktop live-schema parity (Nov 28, 2026).
--
-- Live's database carries schema the POS repo's migrations never
-- created (applied directly on live during development): the 15
-- per-printer receipt width/pad columns (128/129/130), pool
-- transaction recipients, recipe sections, and the two rider
-- tables. The POS code SELECTs them, so on a migration-built
-- desktop DB those queries fail — the settings API 500s, the till
-- boots with settings = null, charges_dine_in_only reads false,
-- and a takeaway bill's preview gains the 8% service charge the
-- server scopes out (TOTAL_MISMATCH, "Farq: Rs 1.6" on a Rs 20
-- roti — owner, Nov 28).
--
-- This file brings the desktop schema to parity with live. DDL
-- copied from live's information_schema / pg_dump (read-only,
-- Nov 28). Numbered 900 so it always applies after every POS
-- migration; idempotent guards throughout.

-- tenant_settings: per-printer slip widths (128) + pads (129/130)
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_width_kitchen integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_width_cashier integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_width_bar integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_kitchen integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_cashier integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_bar integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_top_kitchen integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_top_cashier integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_top_bar integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_bottom_kitchen integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_bottom_cashier integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_bottom_bar integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_right_kitchen integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_right_cashier integer;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS receipt_pad_right_bar integer;

-- pool_transactions: who received an issue
ALTER TABLE pool_transactions ADD COLUMN IF NOT EXISTS recipient_id uuid;
ALTER TABLE pool_transactions ADD COLUMN IF NOT EXISTS recipient_type text;

-- recipes: owning section
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS section_id uuid;

-- rider_payments (live-only table)
CREATE TABLE IF NOT EXISTS rider_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    rider_user_id uuid NOT NULL,
    trading_day date NOT NULL,
    amount_paisa integer NOT NULL,
    till_session_id uuid,
    received_by uuid NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    order_ids uuid[],
    CONSTRAINT rider_payments_amount_paisa_check CHECK ((amount_paisa > 0)),
    CONSTRAINT rider_payments_pkey PRIMARY KEY (id),
    CONSTRAINT rider_payments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT rider_payments_branch_id_fkey FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    CONSTRAINT rider_payments_rider_user_id_fkey FOREIGN KEY (rider_user_id) REFERENCES users(id),
    CONSTRAINT rider_payments_till_session_id_fkey FOREIGN KEY (till_session_id) REFERENCES till_sessions(id),
    CONSTRAINT rider_payments_received_by_fkey FOREIGN KEY (received_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_rider_payments_rider_day ON rider_payments USING btree (tenant_id, rider_user_id, trading_day);
CREATE INDEX IF NOT EXISTS idx_rider_payments_session ON rider_payments USING btree (tenant_id, till_session_id) WHERE (till_session_id IS NOT NULL);
ALTER TABLE rider_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_tenant_isolation ON rider_payments;
CREATE POLICY tenants_tenant_isolation ON rider_payments USING ((tenant_id = (current_setting('app.tenant_id'::text, true))::uuid));
GRANT SELECT, INSERT ON TABLE rider_payments TO pos_app;

-- rider_refund_adjustments (live-only table)
CREATE TABLE IF NOT EXISTS rider_refund_adjustments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    rider_user_id uuid NOT NULL,
    trading_day date NOT NULL,
    order_id uuid NOT NULL,
    order_number integer,
    refund_amount_paisa integer NOT NULL,
    is_full_refund boolean DEFAULT false NOT NULL,
    cash_already_received boolean DEFAULT false NOT NULL,
    cash_received_paisa integer DEFAULT 0 NOT NULL,
    refunded_by uuid NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rider_refund_adjustments_refund_amount_paisa_check CHECK ((refund_amount_paisa > 0)),
    CONSTRAINT rider_refund_adjustments_pkey PRIMARY KEY (id),
    CONSTRAINT rider_refund_adjustments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT rider_refund_adjustments_branch_id_fkey FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    CONSTRAINT rider_refund_adjustments_rider_user_id_fkey FOREIGN KEY (rider_user_id) REFERENCES users(id),
    CONSTRAINT rider_refund_adjustments_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    CONSTRAINT rider_refund_adjustments_refunded_by_fkey FOREIGN KEY (refunded_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_rider_refund_adj_order ON rider_refund_adjustments USING btree (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_rider_refund_adj_rider_day ON rider_refund_adjustments USING btree (tenant_id, rider_user_id, trading_day);
ALTER TABLE rider_refund_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_tenant_isolation ON rider_refund_adjustments;
CREATE POLICY tenants_tenant_isolation ON rider_refund_adjustments USING ((tenant_id = (current_setting('app.tenant_id'::text, true))::uuid));
GRANT SELECT, INSERT ON TABLE rider_refund_adjustments TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (900, 'Desktop live-schema parity: receipt width/pad columns (128/129/130), pool recipient, recipe section, rider_payments + rider_refund_adjustments tables')
ON CONFLICT (version) DO NOTHING;
