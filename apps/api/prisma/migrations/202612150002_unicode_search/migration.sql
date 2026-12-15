-- ILIKE in a C locale only folds ASCII. Preserve existing collations where Cyrillic works.
DO $$
BEGIN
  IF lower('ЁЯ') <> 'ёя' THEN
    ALTER TABLE users
      ALTER COLUMN display_name TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE material_types
      ALTER COLUMN name TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE product_types
      ALTER COLUMN name TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE skus
      ALTER COLUMN article TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN name TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN code TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN brand TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE receipts
      ALTER COLUMN batch_snapshot TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN supplier_snapshot TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN material_snapshot TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE production_runs
      ALTER COLUMN number TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE production_inputs
      ALTER COLUMN batch_snapshot TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE production_outputs
      ALTER COLUMN product_snapshot TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE shipments
      ALTER COLUMN customer_snapshot TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN number TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE shipment_items
      ALTER COLUMN sku_name TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN article TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN product_snapshot TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE write_offs
      ALTER COLUMN batch_snapshot TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN reason TYPE text COLLATE pg_catalog."und-x-icu",
      ALTER COLUMN number TYPE text COLLATE pg_catalog."und-x-icu";
    ALTER TABLE corrections
      ALTER COLUMN number TYPE text COLLATE pg_catalog."und-x-icu";
  END IF;
END $$;
