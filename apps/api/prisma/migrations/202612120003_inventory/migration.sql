CREATE FUNCTION forbid_batch_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Posted batch cannot be edited' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER immutable_posted_batch BEFORE UPDATE ON batches
  FOR EACH ROW EXECUTE FUNCTION forbid_batch_update();

CREATE INDEX idempotency_user_key_lookup ON idempotency_keys (user_id, key);
