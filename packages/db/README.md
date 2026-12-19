# packages/db

PostgreSQL 16 schema, migrations, RLS policies, and typed parameterized query helpers.

## Bootstrap roles (staging and production)

Roles `app_owner` and `app_user` must exist before migrations run. Locally, Docker runs
`docker/postgres/init/01-bootstrap-roles.sh`. On staging and production, run
`scripts/db-bootstrap-roles.sql` once as PostgreSQL superuser with passwords supplied via
environment variables.

## Migrations

Run migrations as `app_owner` using `MIGRATION_DATABASE_URL`:

```bash
npm run migrate -w @product-name/db
```

Runtime API and worker processes connect exclusively as `app_user` (`DATABASE_URL`), which has
no `SUPERUSER`, no `BYPASSRLS`, and no `CREATE` privileges.
