-- Draft only. Requires users, batches and operations to exist with UUID primary keys.
CREATE TABLE stock_balances (
 batch_id uuid PRIMARY KEY REFERENCES batches(id) ON DELETE RESTRICT,
 quantity numeric(15,3) NOT NULL CHECK (quantity >= 0),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE stock_movements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 operation_id uuid NOT NULL REFERENCES operations(id) ON DELETE RESTRICT,
 batch_id uuid NOT NULL REFERENCES batches(id) ON DELETE RESTRICT,
 delta numeric(15,3) NOT NULL CHECK (delta <> 0),
 effective_date date NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_history_idx ON stock_movements(batch_id,effective_date,created_at,id);
CREATE INDEX stock_movements_operation_idx ON stock_movements(operation_id);
CREATE TABLE idempotency_keys (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 route text NOT NULL,
 key uuid NOT NULL,
 request_hash text NOT NULL,
 response_status integer,
 response_body jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,route,key),
 CHECK ((response_status IS NULL) = (response_body IS NULL))
);
-- Runtime role must not own schema; revoke UPDATE/DELETE on ledger after role provisioning.
