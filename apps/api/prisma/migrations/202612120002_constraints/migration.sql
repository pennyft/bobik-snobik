INSERT INTO roles (id, code)
SELECT gen_random_uuid(), code FROM unnest(enum_range(NULL::"RoleCode")) AS code;

CREATE SEQUENCE raw_batch_number_seq;
CREATE SEQUENCE product_batch_number_seq;

ALTER TABLE batches ADD CONSTRAINT batch_kind_type CHECK (
  (kind = 'RAW' AND material_type_id IS NOT NULL AND product_type_id IS NULL)
  OR (kind = 'PRODUCT' AND material_type_id IS NULL AND product_type_id IS NOT NULL)
);
ALTER TABLE receipts ADD CONSTRAINT receipt_positive_weight CHECK (weight > 0 AND weight <> 'NaN');
ALTER TABLE production_inputs ADD CONSTRAINT production_input_positive_weight CHECK (weight > 0 AND weight <> 'NaN');
ALTER TABLE production_outputs ADD CONSTRAINT production_output_positive_weight CHECK (weight > 0 AND weight <> 'NaN');
ALTER TABLE shipment_items ADD CONSTRAINT shipment_positive_weight CHECK (weight > 0 AND weight <> 'NaN');
ALTER TABLE write_offs ADD CONSTRAINT write_off_positive_weight CHECK (weight > 0 AND weight <> 'NaN');
ALTER TABLE stock_movements ADD CONSTRAINT movement_nonzero CHECK (delta <> 0 AND delta <> 'NaN');
ALTER TABLE stock_balances ADD CONSTRAINT balance_nonnegative CHECK (quantity >= 0 AND quantity <> 'NaN');
ALTER TABLE corrections ADD CONSTRAINT correction_distinct CHECK (
  operation_id <> original_operation_id AND replacement_operation_id IS DISTINCT FROM operation_id
  AND replacement_operation_id IS DISTINCT FROM original_operation_id
);

CREATE FUNCTION check_batch_reference_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM batches WHERE id = NEW.batch_id AND kind = TG_ARGV[0]::"BatchKind" FOR SHARE) THEN
    RAISE EXCEPTION 'Invalid batch reference kind' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER receipt_batch_kind BEFORE INSERT OR UPDATE OF batch_id ON receipts
  FOR EACH ROW EXECUTE FUNCTION check_batch_reference_kind('RAW');
CREATE TRIGGER input_batch_kind BEFORE INSERT OR UPDATE OF batch_id ON production_inputs
  FOR EACH ROW EXECUTE FUNCTION check_batch_reference_kind('RAW');
CREATE TRIGGER output_batch_kind BEFORE INSERT OR UPDATE OF batch_id ON production_outputs
  FOR EACH ROW EXECUTE FUNCTION check_batch_reference_kind('PRODUCT');
CREATE TRIGGER shipment_batch_kind BEFORE INSERT OR UPDATE OF batch_id ON shipment_items
  FOR EACH ROW EXECUTE FUNCTION check_batch_reference_kind('PRODUCT');

CREATE FUNCTION immutable_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'Kind cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER immutable_batch_kind BEFORE UPDATE OF kind ON batches FOR EACH ROW EXECUTE FUNCTION immutable_kind();
CREATE TRIGGER immutable_operation_kind BEFORE UPDATE OF kind ON operations FOR EACH ROW EXECUTE FUNCTION immutable_kind();

CREATE FUNCTION check_operation_reference_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM operations WHERE id = NEW.operation_id AND kind = TG_ARGV[0]::"OperationKind") THEN
    RAISE EXCEPTION 'Invalid operation reference kind' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER receipt_operation_kind BEFORE INSERT OR UPDATE OF operation_id ON receipts
  FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('RECEIPT');
CREATE TRIGGER production_operation_kind BEFORE INSERT OR UPDATE OF operation_id ON production_runs
  FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('PRODUCTION');
CREATE TRIGGER shipment_operation_kind BEFORE INSERT OR UPDATE OF operation_id ON shipments
  FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('SHIPMENT');
CREATE TRIGGER writeoff_operation_kind BEFORE INSERT OR UPDATE OF operation_id ON write_offs
  FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('WRITE_OFF');
CREATE TRIGGER correction_operation_kind BEFORE INSERT OR UPDATE OF operation_id ON corrections
  FOR EACH ROW EXECUTE FUNCTION check_operation_reference_kind('CORRECTION');
