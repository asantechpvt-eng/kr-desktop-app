-- Desktop seed supplement (Nov 28): data for the live-schema-parity
-- columns/tables added by 900_desktop_live_schema_parity.sql.
-- Applied after seed-first-run.sql on every start; idempotent.

UPDATE tenant_settings SET receipt_width_kitchen = 46, receipt_width_cashier = 46, receipt_width_bar = 46, receipt_pad_kitchen = 2, receipt_pad_cashier = 2, receipt_pad_bar = 2, receipt_pad_top_kitchen = NULL, receipt_pad_top_cashier = NULL, receipt_pad_top_bar = NULL, receipt_pad_bottom_kitchen = 5, receipt_pad_bottom_cashier = 5, receipt_pad_bottom_bar = 5, receipt_pad_right_kitchen = 0, receipt_pad_right_cashier = 0, receipt_pad_right_bar = 0 WHERE tenant_id = '990624c4-8aff-4e9b-b957-8f9264fc24bf';

UPDATE pool_transactions SET recipient_id = NULL, recipient_type = 'expense' WHERE id = 'f822a082-c794-40ef-970c-f2bc8ab76e5c';
UPDATE pool_transactions SET recipient_id = NULL, recipient_type = 'other' WHERE id = '1fe857ac-09db-42fd-acd5-e5e46142bca0';
UPDATE pool_transactions SET recipient_id = NULL, recipient_type = 'other' WHERE id = 'c5d47c3b-9062-4101-91e6-c2697c1d85a5';
UPDATE pool_transactions SET recipient_id = 'dd26b137-4785-4ba2-9fc4-dd436bd0764e', recipient_type = 'section' WHERE id = '4b8be9f2-cea0-4a8d-9ae2-7fdc45ee539e';
UPDATE pool_transactions SET recipient_id = '6a4ac3df-4117-4116-94dc-402d930a8c46', recipient_type = 'section' WHERE id = '80d8b136-4e1a-4555-a7af-714fc416b667';
-- pool_transactions recipient rows: 5

UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '82864f50-2701-4250-920e-180087f73e04';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '03fc7751-17b3-4af2-84b9-5d1caf38b303';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '789b96b7-9cc4-4e21-b6cb-c0a7872f381e';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '3be16998-ccb2-4fde-ac0e-ec4a55d0436b';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '91d24b61-283a-4e44-9d67-ab5e28388e68';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '734cf6bb-ec3b-43f4-ac6d-0a482da2e54e';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '8267d76f-f7b6-40ec-b2aa-3b1057fb0ff7';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '6491f832-31a3-4b01-8aac-84ae6658260c';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '7ad748a8-4149-4deb-b8f3-f46669758484';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'bc27bc7f-b8da-416c-b6ed-69e0da96bd56';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '9d1a3ae0-c5d9-4b22-9bea-47e6f80dd6fc';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '503ca6bd-c8ad-4b1c-8d83-4380864a4d6d';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'ff1bdf96-a02d-4757-a770-d79ea2cbe1c5';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '430c1e68-4e9c-4030-864c-94a734983a5f';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'cf22491f-54d3-4229-997d-2f20e94bcbde';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'b3a083e8-2b03-4590-b129-e927873a9d8d';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'a7f316c2-e198-426b-bf3f-130815f03da3';
UPDATE recipes SET section_id = '9e7ab4ee-7a64-4973-926c-65d31c9533a7' WHERE id = 'c428bc5a-ddd8-4bea-bc6d-255f51c1e6fe';
UPDATE recipes SET section_id = '9e7ab4ee-7a64-4973-926c-65d31c9533a7' WHERE id = '7a9d7cf2-be3f-452c-b72b-58f8973ac344';
UPDATE recipes SET section_id = '9e7ab4ee-7a64-4973-926c-65d31c9533a7' WHERE id = '8f8bc864-77f3-4491-8991-20ad9795749c';
UPDATE recipes SET section_id = '9e7ab4ee-7a64-4973-926c-65d31c9533a7' WHERE id = '2d6cd16d-88c1-4488-90d8-10cefbd2d30d';
UPDATE recipes SET section_id = '9e7ab4ee-7a64-4973-926c-65d31c9533a7' WHERE id = '3f1a49e5-1a34-48c3-bc22-4b3d0f016a9c';
UPDATE recipes SET section_id = '6a4ac3df-4117-4116-94dc-402d930a8c46' WHERE id = '6e112eed-4617-45a6-abdb-34004ef042ab';
UPDATE recipes SET section_id = '8fa28fdb-0c2d-4065-b39a-de46560a4867' WHERE id = '3fe86caf-9c15-4a61-bc73-94953f396a17';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = '7305d70f-bd0f-40a1-b48e-c5eb2d532a3d';
UPDATE recipes SET section_id = '9e1c032d-176e-468f-9905-f12f756eb6ee' WHERE id = 'e0eeee52-49f8-4352-b7cc-744306a866cb';
-- recipes section rows: 26

INSERT INTO rider_payments (id, tenant_id, branch_id, rider_user_id, trading_day, amount_paisa, till_session_id, received_by, note, created_at, order_ids) VALUES ('9424a451-75ed-4584-9cc3-701fc7d9fea4', '990624c4-8aff-4e9b-b957-8f9264fc24bf', '53126941-78e3-4511-9940-bff6b7cff393', 'cf3f84d8-f5e8-4ab0-8ae0-66ed7d329e75', '2026-11-04', 357900, 'b279b6b0-34b3-4073-ba01-68bf8317f0b8', 'e1ec286d-0866-4ea6-9710-42472396bc49', NULL, '2026-11-04T18:14:58.363844+00:00', '{13399845-69fc-4add-a207-847d1d200705}') ON CONFLICT (id) DO NOTHING;

INSERT INTO item_cancellations (id, tenant_id, order_id, till_session_id, order_number, item_id, deal_id, item_name, variant_name, qty, unit_price_paisa, reason, removed_by, removed_at, status, approved_by, approved_at, created_at, client_ref) VALUES ('0bb5b79b-b533-4e94-a319-d5ec135badf1', '990624c4-8aff-4e9b-b957-8f9264fc24bf', '1db40e3d-459a-42b2-883f-cad10d4ea369', '261a5ed9-174b-44ee-94b3-c2fd2898f7d8', 9, '8d56a0b4-61a3-4dab-a8c7-cd51e189179a', NULL, 'ROTI 1 PC', 'Full', 2.0, 2000, NULL, 'e1ec286d-0866-4ea6-9710-42472396bc49', '2026-11-24T00:04:08.778142+00:00', 'approved', '17e125e4-4dd8-4550-97a4-33175857e7d8', '2026-11-24T00:13:15.611813+00:00', '2026-11-24T00:04:08.778142+00:00', NULL) ON CONFLICT (id) DO NOTHING;
