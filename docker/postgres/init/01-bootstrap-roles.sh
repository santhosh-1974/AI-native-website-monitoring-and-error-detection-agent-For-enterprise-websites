#!/bin/sh
set -eu

# Bootstrap least-privilege roles before migrations run (BACKEND_SCHEMA.md section 4).
# app_owner owns schema and runs migrations.
# app_user is used at runtime and must never bypass RLS.
psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=app_owner_user="$APP_OWNER_USER" \
  --set=app_owner_password="$APP_OWNER_PASSWORD" \
  --set=app_user="$APP_USER" \
  --set=app_user_password="$APP_USER_PASSWORD" \
  --set=db_name="$POSTGRES_DB" <<'SQL'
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
SQL
