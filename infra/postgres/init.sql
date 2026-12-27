\set ON_ERROR_STOP on
\getenv migrate_password MIGRATE_PASSWORD
\getenv api_password API_PASSWORD

BEGIN;
-- Пароли подставляются psql как строковые литералы только при создании ролей.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
CREATE ROLE moy_sklad_migrate LOGIN PASSWORD :'migrate_password';
CREATE ROLE moy_sklad_api LOGIN PASSWORD :'api_password';

REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO moy_sklad_migrate, moy_sklad_api;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO moy_sklad_migrate;
GRANT USAGE ON SCHEMA public TO moy_sklad_api;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO moy_sklad_api;
ALTER DEFAULT PRIVILEGES FOR ROLE moy_sklad_migrate IN SCHEMA public
    GRANT SELECT ON TABLES TO moy_sklad_api;
COMMIT;
