BEGIN;
-- Retain every completion. Only an unreversed run closes the load.
ALTER TABLE production_runs DROP CONSTRAINT production_runs_oven_id_key;
CREATE INDEX production_runs_oven_id_idx ON production_runs(oven_id);
CREATE FUNCTION check_active_drying() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
 IF TG_TABLE_NAME='production_runs' THEN target:=NEW.oven_id;
 ELSE
   SELECT oven_id INTO target FROM oven_loads WHERE operation_id=NEW.original_operation_id;
 END IF;
 IF target IS NULL THEN RETURN NULL; END IF;
 PERFORM 1 FROM batches WHERE id=target FOR UPDATE;
 IF (SELECT count(*) FROM production_runs p LEFT JOIN corrections c ON c.original_operation_id=p.operation_id
     WHERE p.oven_id=target AND c.operation_id IS NULL)
    > (SELECT count(*) FROM oven_loads l LEFT JOIN corrections c ON c.original_operation_id=l.operation_id
       WHERE l.oven_id=target AND c.operation_id IS NULL) THEN
   RAISE EXCEPTION 'Invalid active drying' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER active_drying AFTER INSERT ON production_runs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_active_drying();
CREATE CONSTRAINT TRIGGER active_load AFTER INSERT ON corrections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_active_drying();
ALTER TABLE shipment_items ADD COLUMN stock_product_id uuid REFERENCES product_types(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
UPDATE shipment_items i SET stock_product_id=k.product_type_id FROM skus k,shipments h
 WHERE k.id=i.sku_id AND h.operation_id=i.shipment_id AND h.stock_model='PACKED';
COMMIT;
