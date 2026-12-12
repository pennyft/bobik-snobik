-- Run as the migration owner in the dedicated application database.
-- psql -v ON_ERROR_STOP=1 -v runtime_role=bobik_runtime -f runtime-grants.sql
BEGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"runtime_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"runtime_role";
GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO :"runtime_role";
REVOKE SELECT ON TABLE _prisma_migrations FROM :"runtime_role";
GRANT INSERT, UPDATE ON users, sessions, material_types, product_types, suppliers, customers TO :"runtime_role";
GRANT DELETE ON sessions TO :"runtime_role";
GRANT INSERT, DELETE ON user_roles TO :"runtime_role";
GRANT INSERT ON audit_logs TO :"runtime_role";
COMMIT;
