BEGIN;
CREATE TYPE "ShipmentStock" AS ENUM ('BULK','PACKED');
ALTER TABLE shipments ADD COLUMN stock_model "ShipmentStock" NOT NULL DEFAULT 'BULK';
ALTER TABLE shipments ALTER COLUMN stock_model SET DEFAULT 'PACKED';
CREATE FUNCTION require_ready_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.stock_model <> 'PACKED' THEN
   RAISE EXCEPTION 'Only packaged shipments can be posted' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER shipment_model BEFORE INSERT OR UPDATE OF stock_model ON shipments
 FOR EACH ROW EXECUTE FUNCTION require_ready_shipment();
DROP TRIGGER shipment_batch_kind ON shipment_items;
CREATE FUNCTION check_shipped_sku() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
  SELECT FROM shipments h JOIN batches b ON b.id=NEW.batch_id
  JOIN skus k ON k.id=b.sku_id WHERE h.operation_id=NEW.shipment_id AND h.stock_model='PACKED'
  AND b.kind='PACKED' AND k.id=NEW.sku_id AND k.pack_grams=NEW.pack_grams
  AND NEW.legacy_batch_id IS NULL AND NEW.packs>0 AND NEW.packs::numeric*k.pack_grams=NEW.weight*1000
 ) THEN RAISE EXCEPTION 'Invalid shipment stock' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER shipment_batch_kind BEFORE INSERT OR UPDATE ON shipment_items
 FOR EACH ROW EXECUTE FUNCTION check_shipped_sku();
COMMIT;
