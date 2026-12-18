\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH moves AS (
 SELECT batch_id, operation_id, effective_date, created_at, min(id::text) AS first_id,
        sum(delta) AS delta,sum(delta_packs) AS packs
 FROM stock_movements GROUP BY batch_id,operation_id,effective_date,created_at
), postings AS (
 SELECT m.batch_id,m.effective_date,coalesce(o.created_at,m.created_at) created_at,
 coalesce(o.id,m.operation_id),min(m.first_id) first_id,sum(m.packs) packs,sum(m.delta) delta
 FROM moves m LEFT JOIN corrections c ON c.replacement_operation_id=m.operation_id
 LEFT JOIN operations o ON o.id=c.operation_id AND o.effective_date=m.effective_date
 GROUP BY 1,2,3,4
), history AS (
 SELECT *,sum(packs) OVER(PARTITION BY batch_id ORDER BY effective_date,created_at,first_id ROWS UNBOUNDED PRECEDING) AS packed_running,sum(delta) OVER(PARTITION BY batch_id ORDER BY effective_date,created_at,first_id ROWS UNBOUNDED PRECEDING) AS running
 FROM postings
), totals AS (
 SELECT batch_id,sum(packs) AS packs,min(packed_running) AS min_packs,sum(delta) AS quantity,min(running) AS minimum,min(effective_date) AS started
 FROM history GROUP BY batch_id
), pack_rows AS (
 SELECT l.*,o.kind,
 CASE WHEN o.kind='PACKING' THEN good_packs ELSE -bad_packs END AS units
 FROM pack_lines l JOIN operations o ON o.id=l.operation_id
), documents AS (
 SELECT operation_id,batch_id,weight AS delta FROM receipts
 UNION ALL SELECT operation_id,batch_id,-weight FROM oven_loads
 UNION ALL SELECT operation_id,oven_id,weight FROM oven_loads
 UNION ALL SELECT i.run_id,coalesce(p.oven_id,i.batch_id),-i.weight FROM production_inputs i JOIN production_runs p ON p.operation_id=i.run_id
 UNION ALL SELECT run_id,batch_id,weight FROM production_outputs
 UNION ALL SELECT shipment_id,batch_id,-weight FROM shipment_items
 UNION ALL SELECT operation_id,batch_id,-weight FROM write_offs
 UNION ALL SELECT operation_id,product_id,-((good_packs::numeric+bad_packs)*pack_grams/1000+waste_kg) FROM pack_rows WHERE kind='PACKING'
 UNION ALL SELECT operation_id,batch_id,units::numeric*pack_grams/1000 FROM pack_rows
), pack_units AS (
 SELECT operation_id,batch_id,units FROM pack_rows
 UNION ALL SELECT i.shipment_id,i.batch_id,-i.packs FROM shipment_items i JOIN shipments h ON h.operation_id=i.shipment_id WHERE h.stock_model='PACKED'
), expected_units AS (
 SELECT * FROM pack_units
 UNION ALL SELECT c.operation_id,u.batch_id,-u.units FROM corrections c JOIN pack_units u ON u.operation_id=c.original_operation_id
), expected AS (
 SELECT * FROM documents
 UNION ALL SELECT c.operation_id,d.batch_id,-d.delta FROM corrections c
 JOIN documents d ON d.operation_id=c.original_operation_id
), issues AS (
 SELECT 'balance/history' AS fault,b.id FROM batches b
 LEFT JOIN totals t ON t.batch_id=b.id LEFT JOIN stock_balances s ON s.batch_id=b.id
 WHERE (b.kind IN ('RAW','OVEN','PACKED') OR b.id=b.product_type_id OR s.batch_id IS NOT NULL OR t.batch_id IS NOT NULL) AND (t.quantity IS NULL OR s.quantity IS DISTINCT FROM t.quantity OR t.minimum<0
 OR NOT EXISTS (SELECT FROM documents d WHERE d.batch_id=b.id AND d.delta>0))
 UNION ALL
 SELECT 'movement/document',coalesce(e.operation_id,m.operation_id) FROM (SELECT operation_id,batch_id,sum(delta) delta FROM expected GROUP BY operation_id,batch_id) e
 FULL JOIN moves m USING(operation_id,batch_id)
 WHERE e.delta IS DISTINCT FROM m.delta
 UNION ALL
 SELECT 'operation/date',o.id FROM operations o LEFT JOIN moves m ON m.operation_id=o.id
 WHERE m.operation_id IS NULL OR m.effective_date<>o.effective_date OR m.created_at<>o.created_at
 UNION ALL
 SELECT 'pack balance',b.id FROM batches b
 LEFT JOIN skus k ON k.id=b.sku_id LEFT JOIN totals t ON t.batch_id=b.id
 LEFT JOIN stock_balances s ON s.batch_id=b.id
 WHERE s.packs IS DISTINCT FROM t.packs OR t.min_packs<0 OR (b.kind='PACKED')<>(s.packs IS NOT NULL)
 OR s.quantity*1000<>s.packs::numeric*k.pack_grams
 UNION ALL
 SELECT 'pack movement',coalesce(l.operation_id,m.operation_id)
 FROM expected_units l FULL JOIN (SELECT * FROM moves WHERE packs IS NOT NULL) m USING (operation_id,batch_id)
 WHERE l.units IS DISTINCT FROM m.packs
 UNION ALL
 SELECT 'pack document',l.operation_id FROM pack_rows l JOIN pack_documents d USING(operation_id)
 JOIN batches b ON b.id=l.batch_id
 WHERE b.sku_id IS DISTINCT FROM l.sku_id OR (d.reason IS NULL AND (l.bad_packs>0 OR l.waste_kg>0))
 OR (l.kind='PACK_WRITE_OFF' AND (l.good_packs<>0 OR l.bad_packs=0 OR l.waste_kg<>0))
 OR (l.kind='PACKING' AND l.good_packs=0)
 UNION ALL
 SELECT 'drying',l.operation_id FROM oven_loads l
 LEFT JOIN corrections cancelled ON cancelled.original_operation_id=l.operation_id
 LEFT JOIN production_runs p ON p.oven_id=l.oven_id AND NOT EXISTS (SELECT FROM corrections c WHERE c.original_operation_id=p.operation_id)
 LEFT JOIN stock_balances s ON s.batch_id=l.oven_id
 WHERE s.quantity IS DISTINCT FROM CASE WHEN p.operation_id IS NULL AND cancelled.operation_id IS NULL THEN l.weight ELSE 0 END OR (cancelled.operation_id IS NOT NULL AND p.operation_id IS NOT NULL)
 OR (p.operation_id IS NOT NULL AND NOT EXISTS (SELECT FROM production_inputs i WHERE i.run_id=p.operation_id AND i.batch_id=l.batch_id AND i.weight=l.weight))
 UNION ALL
 SELECT 'shipment model',h.operation_id FROM shipments h JOIN shipment_items i ON i.shipment_id=h.operation_id JOIN batches b ON b.id=i.batch_id
 WHERE (h.stock_model='PACKED' AND (b.kind<>'PACKED' OR b.sku_id IS DISTINCT FROM i.sku_id OR i.packs IS NULL))
 OR (h.stock_model='BULK' AND b.kind<>'PRODUCT')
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
