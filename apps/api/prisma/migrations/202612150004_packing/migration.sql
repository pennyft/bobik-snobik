BEGIN;
ALTER TYPE "BatchKind" ADD VALUE 'PACKED';
ALTER TYPE "OperationKind" ADD VALUE 'PACKING';
ALTER TYPE "OperationKind" ADD VALUE 'PACK_WRITE_OFF';
CREATE SEQUENCE pack_number_seq;
ALTER TABLE write_offs ADD COLUMN is_defect boolean NOT NULL DEFAULT false;
CREATE TRIGGER dry_defect_kind BEFORE INSERT OR UPDATE ON write_offs
 FOR EACH ROW WHEN (NEW.is_defect) EXECUTE FUNCTION check_batch_reference_kind('PRODUCT');
ALTER TABLE batches ADD COLUMN sku_id uuid UNIQUE REFERENCES skus(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 DROP CONSTRAINT batch_kind_type,
 ADD CONSTRAINT batch_kind_type CHECK (
   (kind='RAW' AND material_type_id IS NOT NULL AND product_type_id IS NULL AND sku_id IS NULL)
   OR (kind='PRODUCT' AND material_type_id IS NULL AND product_type_id IS NOT NULL AND sku_id IS NULL)
   OR (kind='OVEN' AND material_type_id IS NULL AND product_type_id IS NULL AND sku_id IS NULL)
   OR (kind::text='PACKED' AND material_type_id IS NULL AND product_type_id IS NULL AND sku_id IS NOT NULL)
 );
ALTER TABLE stock_movements ADD COLUMN delta_packs bigint CHECK(delta_packs<>0);
ALTER TABLE stock_balances ADD COLUMN packs bigint CHECK(packs>=0);

CREATE TABLE pack_documents (
 operation_id uuid PRIMARY KEY REFERENCES operations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 number text COLLATE pg_catalog."und-x-icu" NOT NULL UNIQUE,
 reason text CHECK(length(btrim(reason)) BETWEEN 1 AND 500)
);
CREATE TABLE pack_lines (
 operation_id uuid NOT NULL REFERENCES pack_documents(operation_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 sku_id uuid NOT NULL REFERENCES skus(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 batch_id uuid NOT NULL REFERENCES batches(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 product_id uuid NOT NULL REFERENCES batches(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 product_snapshot text COLLATE pg_catalog."und-x-icu" NOT NULL,
 sku_name text COLLATE pg_catalog."und-x-icu" NOT NULL,
 article text COLLATE pg_catalog."und-x-icu" NOT NULL,
 brand text,
 pack_grams integer NOT NULL CHECK(pack_grams>0),
 good_packs integer NOT NULL CHECK(good_packs>=0),
 bad_packs integer NOT NULL CHECK(bad_packs>=0),
 waste_kg numeric(15,3) NOT NULL CHECK(waste_kg>=0 AND waste_kg<>'NaN'),
 PRIMARY KEY(operation_id,sku_id)
);
CREATE INDEX pack_lines_batch_id_idx ON pack_lines(batch_id);
CREATE INDEX pack_lines_product_id_idx ON pack_lines(product_id);
CREATE INDEX pack_lines_sku_id_idx ON pack_lines(sku_id);

CREATE FUNCTION check_pack_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
   SELECT FROM operations o JOIN pack_documents d ON d.operation_id=o.id
   JOIN skus s ON s.id=NEW.sku_id
   JOIN batches b ON b.sku_id=s.id AND b.id=NEW.batch_id
   JOIN batches p ON p.id=NEW.product_id AND p.product_type_id=p.id
   WHERE o.id=NEW.operation_id AND s.product_type_id=p.id AND s.pack_grams=NEW.pack_grams
   AND (d.reason IS NOT NULL OR (NEW.bad_packs=0 AND NEW.waste_kg=0))
   AND ((o.kind='PACKING' AND NEW.good_packs>0)
     OR (o.kind='PACK_WRITE_OFF' AND NEW.good_packs=0 AND NEW.bad_packs>0 AND NEW.waste_kg=0))
 ) THEN RAISE EXCEPTION 'Invalid packing line' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pack_line_check BEFORE INSERT OR UPDATE ON pack_lines FOR EACH ROW EXECUTE FUNCTION check_pack_line();

-- Both the stock projection and each posted movement carry the physical mass.
CREATE FUNCTION check_pack_mass() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE grams integer; units bigint; kg numeric;
BEGIN
 SELECT s.pack_grams INTO grams FROM batches b JOIN skus s ON b.sku_id=s.id WHERE b.id=NEW.batch_id;
 IF TG_TABLE_NAME='stock_balances' THEN units:=NEW.packs; kg:=NEW.quantity;
 ELSE units:=NEW.delta_packs; kg:=NEW.delta; END IF;
 IF (units IS NULL)<>(grams IS NULL) OR kg*1000<>units::numeric*grams THEN
   RAISE EXCEPTION 'Invalid packed quantity' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_pack_balance BEFORE INSERT OR UPDATE ON stock_balances FOR EACH ROW EXECUTE FUNCTION check_pack_mass();
CREATE TRIGGER check_pack_delta BEFORE INSERT OR UPDATE ON stock_movements FOR EACH ROW EXECUTE FUNCTION check_pack_mass();

CREATE FUNCTION protect_stocked_sku() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.pack_grams,NEW.product_type_id) IS DISTINCT FROM (OLD.pack_grams,OLD.product_type_id)
 AND EXISTS (SELECT FROM batches b JOIN stock_balances s ON s.batch_id=b.id WHERE b.sku_id=OLD.id AND s.packs>0) THEN
  RAISE EXCEPTION 'Cannot redefine stocked SKU' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_stocked_sku BEFORE UPDATE OF pack_grams,product_type_id ON skus FOR EACH ROW EXECUTE FUNCTION protect_stocked_sku();
COMMIT;
