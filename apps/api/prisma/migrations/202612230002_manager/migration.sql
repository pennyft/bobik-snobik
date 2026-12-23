-- PostgreSQL requires the new enum value to be committed before use.
BEGIN;
ALTER TYPE "RoleCode" ADD VALUE IF NOT EXISTS 'M';
COMMIT;
INSERT INTO roles (id, code) VALUES (gen_random_uuid(), 'M') ON CONFLICT (code) DO NOTHING;
