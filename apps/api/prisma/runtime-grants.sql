-- Run as the migration owner in the dedicated application database.
-- psql -v ON_ERROR_STOP=1 -v runtime_role=bobik_runtime -f runtime-grants.sql
BEGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"runtime_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"runtime_role";
GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO :"runtime_role";
REVOKE SELECT ON TABLE _prisma_migrations FROM :"runtime_role";
GRANT INSERT, UPDATE ON users, sessions, material_types, product_types, suppliers, customers TO :"runtime_role";
GRANT INSERT, UPDATE (name_normalized) ON partners TO :"runtime_role";
GRANT INSERT, UPDATE (name,code,article,brand,product_type_id,pack_grams,active) ON skus TO :"runtime_role";
GRANT DELETE ON sessions TO :"runtime_role";
GRANT INSERT, DELETE ON user_roles TO :"runtime_role";
GRANT UPDATE (status) ON shipments TO :"runtime_role";
GRANT INSERT ON audit_logs TO :"runtime_role";
GRANT INSERT ON push_subscriptions, notification_deliveries TO :"runtime_role";
GRANT UPDATE (p256dh, auth, active) ON push_subscriptions TO :"runtime_role";
GRANT UPDATE (status, attempts, next_attempt_at) ON notification_outbox TO :"runtime_role";
GRANT UPDATE (status, attempts) ON notification_deliveries TO :"runtime_role";
GRANT INSERT ON batches, pack_documents, pack_lines, operations, oven_loads, receipts, production_runs, production_inputs,
  production_outputs, stock_movements, notification_outbox, shipments, shipment_items,
  write_offs, corrections TO :"runtime_role";
-- Row locking requires UPDATE on at least one column; a trigger denies batch edits.
GRANT UPDATE (id) ON batches TO :"runtime_role";
GRANT INSERT ON stock_balances, idempotency_keys TO :"runtime_role";
GRANT UPDATE (quantity, packs, updated_at) ON stock_balances TO :"runtime_role";
GRANT UPDATE (response_status, response_body) ON idempotency_keys TO :"runtime_role";
GRANT USAGE ON SEQUENCE pack_number_seq, raw_batch_number_seq, product_batch_number_seq, shipment_number_seq,
  write_off_number_seq, correction_number_seq TO :"runtime_role";
COMMIT;
