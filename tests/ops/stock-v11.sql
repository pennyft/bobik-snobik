-- Run after migration on an isolated clone, before any V1.1 postings.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $$
BEGIN
 IF EXISTS (
   SELECT 1 FROM (
     SELECT coalesce(b.product_type_id,b.id) AS batch_id, sum(v.quantity) quantity
     FROM stock_balances_v1 v JOIN batches b ON b.id=v.batch_id GROUP BY 1
   ) expected FULL JOIN stock_balances actual USING (batch_id)
   WHERE actual.quantity IS DISTINCT FROM expected.quantity
 ) THEN RAISE EXCEPTION 'Changed opening stock'; END IF;
 IF EXISTS (
   SELECT FROM stock_movements m JOIN batches b ON b.id=m.batch_id
   LEFT JOIN batches old ON old.id=m.legacy_batch_id
   WHERE b.kind='PRODUCT' AND old.product_type_id IS DISTINCT FROM b.id
 ) OR EXISTS (
   SELECT FROM production_outputs x JOIN batches b ON b.id=x.legacy_batch_id
   WHERE x.batch_snapshot<>b.number
 ) OR EXISTS (
   SELECT FROM shipment_items WHERE legacy_batch_id IS NULL OR packs IS NOT NULL OR sku_id IS NOT NULL
 ) THEN RAISE EXCEPTION 'Legacy snapshot mismatch'; END IF;
 IF EXISTS (
  SELECT FROM audit_logs a JOIN users u ON u.id=a.entity_id
  WHERE a.action='ROLE_RETIRED' AND (
   (a.safe_details->>'disabled')::boolean AND (u.active OR EXISTS(SELECT FROM user_roles r WHERE r.user_id=u.id))
   OR EXISTS(SELECT FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL))
 ) THEN RAISE EXCEPTION 'Retired access still active'; END IF;
END $$;
COMMIT;
\ir ../../infra/backup/reconcile.sql
