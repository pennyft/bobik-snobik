BEGIN;
LOCK TABLE users, user_roles, batches, stock_balances, stock_movements, operations IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT FROM batches b LEFT JOIN stock_balances s ON s.batch_id=b.id
 LEFT JOIN (SELECT batch_id,sum(delta) qty FROM stock_movements GROUP BY batch_id) t ON t.batch_id=b.id
 WHERE s.quantity IS NULL OR s.quantity IS DISTINCT FROM t.qty)
 THEN RAISE EXCEPTION 'Reconcile legacy ledger before migration'; END IF;
END $$;

-- Preserve assignment evidence and invalidate every affected session.
CREATE TEMP TABLE retired ON COMMIT DROP AS
 SELECT ur.user_id,ur.role_id,NOT EXISTS(SELECT FROM user_roles x WHERE x.user_id=ur.user_id AND x.role_id<>ur.role_id) AS sole
 FROM user_roles ur JOIN roles r ON ur.role_id=r.id WHERE r.code='B';
INSERT INTO audit_logs(id,action,entity_type,entity_id,request_id,safe_details)
 SELECT gen_random_uuid(),'ROLE_RETIRED','user',user_id,'stock-v11',jsonb_build_object('roleId',role_id,'previous','B','disabled',sole) FROM retired;
UPDATE sessions SET revoked_at=now() WHERE user_id IN (SELECT user_id FROM retired) AND revoked_at IS NULL;
UPDATE users SET active=false WHERE id IN (SELECT user_id FROM retired WHERE sole);
DELETE FROM user_roles USING retired WHERE user_roles.user_id=retired.user_id AND user_roles.role_id=retired.role_id;
DELETE FROM roles WHERE code='B';
ALTER TYPE "RoleCode" RENAME TO "PreviousRoleCode";
CREATE TYPE "RoleCode" AS ENUM ('P','S','A');
ALTER TABLE roles ALTER COLUMN code TYPE "RoleCode" USING code::text::"RoleCode";
DROP TYPE "PreviousRoleCode";

ALTER TABLE material_types ADD COLUMN product_type_id uuid REFERENCES product_types(id) ON DELETE RESTRICT ON UPDATE RESTRICT, ADD COLUMN note text;
CREATE INDEX material_types_product_type_id_idx ON material_types(product_type_id);
CREATE TABLE partners(id uuid PRIMARY KEY,name text NOT NULL,name_normalized text NOT NULL UNIQUE);
INSERT INTO partners SELECT gen_random_uuid(),min(name),name_normalized FROM
 (SELECT name,name_normalized FROM suppliers UNION ALL SELECT name,name_normalized FROM customers) n GROUP BY name_normalized;
ALTER TABLE suppliers ADD COLUMN partner_id uuid UNIQUE REFERENCES partners(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE customers ADD COLUMN partner_id uuid UNIQUE REFERENCES partners(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
UPDATE suppliers s SET partner_id=p.id FROM partners p WHERE p.name_normalized=s.name_normalized;
UPDATE customers s SET partner_id=p.id FROM partners p WHERE p.name_normalized=s.name_normalized;
CREATE FUNCTION sync_partner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR NEW.name_normalized IS DISTINCT FROM OLD.name_normalized THEN
   INSERT INTO partners(id,name,name_normalized) VALUES(gen_random_uuid(),NEW.name,NEW.name_normalized)
   ON CONFLICT(name_normalized) DO UPDATE SET name_normalized=excluded.name_normalized RETURNING id INTO NEW.partner_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_supplier BEFORE INSERT OR UPDATE OF name_normalized ON suppliers FOR EACH ROW EXECUTE FUNCTION sync_partner();
CREATE TRIGGER sync_customer BEFORE INSERT OR UPDATE OF name_normalized ON customers FOR EACH ROW EXECUTE FUNCTION sync_partner();
CREATE TABLE skus(id uuid PRIMARY KEY, article text NOT NULL UNIQUE CHECK(btrim(article)<>''),code text NOT NULL UNIQUE,
 name text NOT NULL,brand text,pack_grams integer NOT NULL CHECK(pack_grams>0),active boolean NOT NULL DEFAULT true,
 product_type_id uuid NOT NULL REFERENCES product_types(id) ON DELETE RESTRICT ON UPDATE RESTRICT);
CREATE INDEX skus_product_type_id_idx ON skus(product_type_id);
CREATE TYPE "ShipmentStatus" AS ENUM ('SHIPPED','DELIVERED');
ALTER TABLE shipments ADD COLUMN status "ShipmentStatus" NOT NULL DEFAULT 'SHIPPED';
ALTER TABLE shipment_items ADD COLUMN sku_id uuid REFERENCES skus(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 ADD COLUMN article text, ADD COLUMN sku_name text, ADD COLUMN pack_grams integer, ADD COLUMN packs integer,
 ADD CONSTRAINT pack_snapshot CHECK(num_nonnulls(sku_id,article,sku_name,pack_grams,packs)=0 OR
 (num_nonnulls(sku_id,article,sku_name,pack_grams,packs)=5 AND packs>0 AND pack_grams>0 AND packs::numeric*pack_grams=weight*1000));

DROP INDEX batches_number_key;
DROP INDEX production_runs_number_key;
DROP INDEX production_outputs_batch_id_key;
DROP INDEX receipts_batch_id_key;
DROP INDEX shipment_items_shipment_id_batch_id_key;
CREATE UNIQUE INDEX batches_material_type_id_number_key ON batches(material_type_id,number);
CREATE INDEX production_outputs_batch_id_idx ON production_outputs(batch_id);
CREATE INDEX receipts_batch_id_idx ON receipts(batch_id);
CREATE UNIQUE INDEX shipment_items_shipment_id_sku_id_key ON shipment_items(shipment_id,sku_id);

-- The pool UUID is the product type UUID. Original batch rows and links remain available.
INSERT INTO batches(id,kind,number,product_type_id,effective_date,created_at)
 SELECT p.id,'PRODUCT',p.name,p.id,min(b.effective_date),min(b.created_at)
 FROM batches b JOIN product_types p ON p.id=b.product_type_id GROUP BY p.id;
ALTER TABLE batches ADD CONSTRAINT product_stock_key CHECK(kind='RAW' OR id=product_type_id) NOT VALID;
DO $$ DECLARE tab text; BEGIN
 FOREACH tab IN ARRAY ARRAY['production_outputs','shipment_items','write_offs','stock_movements'] LOOP
 EXECUTE format('ALTER TABLE %I ADD COLUMN legacy_batch_id uuid REFERENCES batches(id)',tab);
 EXECUTE format('UPDATE %I t SET legacy_batch_id=t.batch_id,batch_id=b.product_type_id FROM batches b WHERE t.batch_id=b.id AND b.kind=''PRODUCT'' AND b.id<>b.product_type_id',tab);
 END LOOP;
END $$;
CREATE TABLE stock_balances_v1 AS TABLE stock_balances;
-- Replace only the derived projection, with a retained copy for reconciliation.
DELETE FROM stock_balances s USING batches b WHERE s.batch_id=b.id AND b.kind='PRODUCT';
INSERT INTO stock_balances(batch_id,quantity,updated_at)
 SELECT b.product_type_id,sum(s.quantity),max(s.updated_at) FROM stock_balances_v1 s JOIN batches b ON b.id=s.batch_id
 WHERE b.kind='PRODUCT' GROUP BY b.product_type_id;
DO $$ BEGIN
 IF EXISTS (SELECT FROM (SELECT batch_id,sum(delta) qty FROM stock_movements GROUP BY batch_id) t
 FULL JOIN stock_balances s USING(batch_id) WHERE s.quantity IS DISTINCT FROM t.qty)
 OR EXISTS (SELECT FROM (SELECT sum(sum(delta)) OVER(PARTITION BY batch_id ORDER BY effective_date,created_at,min(id::text)) qty
 FROM stock_movements GROUP BY batch_id,effective_date,created_at,operation_id) h WHERE qty<0)
 THEN RAISE EXCEPTION 'Invalid consolidated ledger'; END IF;
END $$;
COMMIT;
