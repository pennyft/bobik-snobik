BEGIN;
ALTER TYPE "BatchKind" ADD VALUE 'OVEN';
ALTER TYPE "OperationKind" ADD VALUE 'OVEN_LOAD';
-- Comparing the new enum label as text permits a single transactional migration.
ALTER TABLE batches DROP CONSTRAINT batch_kind_type,
 ADD CONSTRAINT batch_kind_type CHECK (
  (kind='RAW' AND material_type_id IS NOT NULL AND product_type_id IS NULL)
  OR (kind='PRODUCT' AND material_type_id IS NULL AND product_type_id IS NOT NULL)
  OR (kind::text='OVEN' AND material_type_id IS NULL AND product_type_id IS NULL)
 );
CREATE TABLE oven_loads (
  operation_id uuid PRIMARY KEY REFERENCES operations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid NOT NULL REFERENCES batches(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  oven_id uuid NOT NULL UNIQUE REFERENCES batches(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  material_snapshot text COLLATE pg_catalog."und-x-icu" NOT NULL,
  weight numeric(15,3) NOT NULL CHECK(weight>0 AND weight<>'NaN')
);
CREATE INDEX oven_loads_batch_id_idx ON oven_loads(batch_id);
CREATE TRIGGER load_operation_kind BEFORE INSERT OR UPDATE ON oven_loads
 FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('OVEN_LOAD');
CREATE TRIGGER load_input_kind BEFORE INSERT OR UPDATE ON oven_loads
 FOR EACH ROW EXECUTE FUNCTION check_batch_reference_kind('RAW');
CREATE FUNCTION check_oven_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM batches WHERE id=NEW.oven_id AND kind='OVEN') THEN
   RAISE EXCEPTION 'Invalid drying stock key' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER load_stock_kind BEFORE INSERT OR UPDATE ON oven_loads
 FOR EACH ROW EXECUTE FUNCTION check_oven_reference();
ALTER TABLE production_runs ADD COLUMN oven_id uuid UNIQUE REFERENCES oven_loads(oven_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE FUNCTION check_drying_input() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT FROM production_runs p JOIN oven_loads l ON l.oven_id=p.oven_id
            WHERE p.operation_id=NEW.run_id AND (NEW.batch_id<>l.batch_id OR NEW.weight<>l.weight)) THEN
   RAISE EXCEPTION 'Drying input must match the entire load' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER drying_input BEFORE INSERT OR UPDATE ON production_inputs
 FOR EACH ROW EXECUTE FUNCTION check_drying_input();
COMMIT;
