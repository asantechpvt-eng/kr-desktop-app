-- Desktop demand original send time (Nov 29, 2026).
--
-- Owner: "demand jani chahye cashier ka pc on ho ya na ho" — a
-- section demand composed on a tablet while the till PC is off
-- is saved on the device and auto-delivers when the PC comes
-- back on. The manager / purchaser must see when staff
-- ACTUALLY sent it, not when it arrived. The device outbox op
-- already carries that time (createdAt); the drain sends it as
-- clientSentAt and the demands API stores it here.
--
-- Numbered 901 so it always applies after every POS migration
-- (and after the 900 live-parity file); idempotent guard.
-- stock_demands already carries table-level grants to pos_app,
-- so the new column needs no GRANT of its own.

ALTER TABLE stock_demands ADD COLUMN IF NOT EXISTS client_sent_at timestamptz;

INSERT INTO _meta.schema_version (version, description)
VALUES (901, 'Desktop demand auto-deliver: stock_demands.client_sent_at (original device send time of an offline-composed demand)')
ON CONFLICT (version) DO NOTHING;
