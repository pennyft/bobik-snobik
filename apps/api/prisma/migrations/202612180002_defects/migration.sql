BEGIN;
-- Both raw material and dried bulk can be written off as defective.
-- Packaged goods always use a separate piece-counted document.
CREATE FUNCTION check_writeoff_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM batches b WHERE b.id=NEW.batch_id AND b.kind IN ('RAW','PRODUCT')) THEN
  RAISE EXCEPTION 'Write-off must reference raw or dried stock' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER dry_defect_kind ON write_offs;
CREATE TRIGGER writeoff_stock BEFORE INSERT OR UPDATE ON write_offs
 FOR EACH ROW EXECUTE FUNCTION check_writeoff_stock();
CREATE FUNCTION check_shipment_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM skus k WHERE k.id=NEW.sku_id AND k.product_type_id=NEW.stock_product_id) THEN
  RAISE EXCEPTION 'Invalid shipment product' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER shipment_product BEFORE INSERT OR UPDATE ON shipment_items FOR EACH ROW EXECUTE FUNCTION check_shipment_product();
COMMIT;
