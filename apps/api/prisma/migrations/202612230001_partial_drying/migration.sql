BEGIN;
-- The existing oven batch identifies one line, including for historical loads.
ALTER TABLE production_runs DROP CONSTRAINT production_runs_oven_id_fkey;
ALTER TABLE oven_loads DROP CONSTRAINT oven_loads_pkey,
 DROP CONSTRAINT oven_loads_oven_id_key,
 ADD PRIMARY KEY (oven_id), ADD UNIQUE (operation_id,batch_id);
ALTER TABLE production_runs ADD FOREIGN KEY (oven_id) REFERENCES oven_loads(oven_id)
 ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE OR REPLACE FUNCTION check_drying_input() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT FROM production_runs p JOIN oven_loads l ON l.oven_id=p.oven_id
            WHERE p.operation_id=NEW.run_id AND (NEW.batch_id<>l.batch_id OR NEW.weight>l.weight)) THEN
   RAISE EXCEPTION 'Invalid drying input' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_active_drying() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE targets uuid[]; target uuid; available numeric; consumed numeric;
BEGIN
 IF TG_TABLE_NAME='production_runs' THEN
   targets:=ARRAY[NEW.oven_id];
 ELSE
   SELECT array_agg(oven_id ORDER BY oven_id) INTO targets FROM (
     SELECT oven_id FROM oven_loads WHERE operation_id=NEW.original_operation_id
     UNION ALL SELECT oven_id FROM production_runs WHERE operation_id=NEW.original_operation_id
   ) affected;
 END IF;
 FOREACH target IN ARRAY coalesce(targets,ARRAY[]::uuid[]) LOOP
   CONTINUE WHEN target IS NULL;
   PERFORM 1 FROM batches WHERE id=target FOR UPDATE;
   SELECT CASE WHEN c.operation_id IS NULL THEN l.weight ELSE 0 END INTO available
   FROM oven_loads l LEFT JOIN corrections c ON c.original_operation_id=l.operation_id WHERE l.oven_id=target;
   SELECT coalesce(sum(i.weight),0) INTO consumed FROM production_runs p
   JOIN production_inputs i ON i.run_id=p.operation_id
   WHERE p.oven_id=target AND NOT EXISTS (SELECT FROM corrections c WHERE c.original_operation_id=p.operation_id);
   IF consumed>available OR (SELECT quantity FROM stock_balances WHERE batch_id=target)
       IS DISTINCT FROM available-consumed THEN
     RAISE EXCEPTION 'Invalid active drying' USING ERRCODE='23514';
   END IF;
 END LOOP;
 RETURN NULL;
END $$;
COMMIT;
