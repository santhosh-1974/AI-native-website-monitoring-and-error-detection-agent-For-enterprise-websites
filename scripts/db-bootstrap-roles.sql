-- Staging and production bootstrap script (run once as PostgreSQL superuser
-- BEFORE running migrations). Mirrors docker/postgres/init/01-bootstrap-roles.sh.
--
-- Usage with psql (never hardcode passwords in this file):
--   psql "$SUPERUSER_URL" -v ON_ERROR_STOP=1 \
--     -v app_owner_user="$APP_OWNER_USER" \
--     -v app_owner_password="$APP_OWNER_PASSWORD" \
--     -v app_user="$APP_USER" \
--     -v app_user_password="$APP_USER_PASSWORD" \
--     -v db_name="$POSTGRES_DB" \
--     -f scripts/db-bootstrap-roles.sql

SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS NOREPLICATION',
  :'app_owner_user',
  :'app_owner_password'
)
WHERE NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = :'app_owner_user'
)\gexec

SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION',
  :'app_user',
  :'app_user_password'
)
WHERE NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname = :'app_user'
)\gexec

SELECT format('GRANT CONNECT, CREATE ON DATABASE %I TO %I', :'db_name', :'app_owner_user')\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db_name', :'app_user')\gexec
SELECT format('ALTER SCHEMA public OWNER TO %I', :'app_owner_user')\gexec
