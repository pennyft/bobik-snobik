\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH moves AS (
 SELECT batch_id, operation_id, effective_date, created_at, min(id::text) AS first_id,
        sum(delta) AS delta
 FROM stock_movements GROUP BY batch_id,operation_id,effective_date,created_at
), history AS (
 SELECT *,sum(delta) OVER(PARTITION BY batch_id ORDER BY effective_date,created_at,first_id ROWS UNBOUNDED PRECEDING) AS running
 FROM moves
), totals AS (
 SELECT batch_id,sum(delta) AS quantity,min(running) AS minimum,min(effective_date) AS started
 FROM history GROUP BY batch_id
), documents AS (
 SELECT operation_id,batch_id,weight AS delta FROM receipts
 UNION ALL SELECT run_id,batch_id,-weight FROM production_inputs
 UNION ALL SELECT run_id,batch_id,weight FROM production_outputs
 UNION ALL SELECT shipment_id,batch_id,-weight FROM shipment_items
 UNION ALL SELECT operation_id,batch_id,-weight FROM write_offs
), expected AS (
 SELECT * FROM documents
 UNION ALL SELECT c.operation_id,d.batch_id,-d.delta FROM corrections c
 JOIN documents d ON d.operation_id=c.original_operation_id
), issues AS (
 SELECT 'balance/history' AS fault,b.id FROM batches b
 LEFT JOIN totals t ON t.batch_id=b.id LEFT JOIN stock_balances s ON s.batch_id=b.id
 WHERE (b.kind='RAW' OR b.id=b.product_type_id OR s.batch_id IS NOT NULL OR t.batch_id IS NOT NULL) AND (t.quantity IS NULL OR s.quantity IS DISTINCT FROM t.quantity OR t.minimum<0
 OR NOT EXISTS (SELECT FROM documents d WHERE d.batch_id=b.id AND d.delta>0))
 UNION ALL
 SELECT 'movement/document',coalesce(e.operation_id,m.operation_id) FROM (SELECT operation_id,batch_id,sum(delta) delta FROM expected GROUP BY operation_id,batch_id) e
 FULL JOIN moves m USING(operation_id,batch_id)
 WHERE e.delta IS DISTINCT FROM m.delta
 UNION ALL
 SELECT 'operation/date',o.id FROM operations o LEFT JOIN moves m ON m.operation_id=o.id
 WHERE m.operation_id IS NULL OR m.effective_date<>o.effective_date OR m.created_at<>o.created_at
 UNION ALL
 SELECT 'pack',shipment_id FROM shipment_items WHERE legacy_batch_id IS NULL AND (sku_id IS NULL OR weight*1000 IS DISTINCT FROM packs::numeric*pack_grams)
 UNION ALL
 SELECT 'production',p.operation_id FROM production_runs p
 LEFT JOIN (SELECT run_id,sum(weight) AS weight FROM production_inputs GROUP BY run_id) i ON i.run_id=p.operation_id
 LEFT JOIN (SELECT run_id,sum(weight) AS weight FROM production_outputs GROUP BY run_id) x ON x.run_id=p.operation_id
 WHERE i.weight IS NULL OR x.weight IS NULL OR x.weight>i.weight
)
SELECT fault,count(*) AS errors,min(id::text) AS example FROM issues GROUP BY fault;
SELECT :ROW_COUNT::int > 0 AS failed \gset
COMMIT;
\if :failed
  \echo Ledger reconciliation failed
  DO $ BEGIN RAISE EXCEPTION 'ledger mismatch'; END $;
\endif
\echo Ledger OK
