CREATE SEQUENCE shipment_number_seq;
CREATE SEQUENCE write_off_number_seq;
CREATE SEQUENCE correction_number_seq;

ALTER TABLE write_offs ADD COLUMN number TEXT;
ALTER TABLE corrections ADD COLUMN number TEXT;
UPDATE write_offs SET number = 'СП-' || nextval('write_off_number_seq');
UPDATE corrections SET number = 'К-' || nextval('correction_number_seq');
ALTER TABLE write_offs ALTER COLUMN number SET NOT NULL;
ALTER TABLE corrections ALTER COLUMN number SET NOT NULL;
CREATE UNIQUE INDEX write_offs_number_key ON write_offs(number);
CREATE UNIQUE INDEX corrections_number_key ON corrections(number);
ALTER TABLE write_offs ADD CONSTRAINT write_off_reason_required CHECK (length(btrim(reason)) BETWEEN 1 AND 500);
ALTER TABLE corrections ADD CONSTRAINT correction_reason_required CHECK (length(btrim(reason)) BETWEEN 1 AND 500);
