# Operations Runbook

## Deploy

1. Confirm CI is green (lint, format, typecheck, PostgreSQL RLS tests, API tests, secret scan, banned pattern scan, `npm audit`).
2. Run role bootstrap once on a new database (`scripts/db-bootstrap-roles.sql`) as superuser.
3. Run migrations as `app_owner` (`MIGRATION_DATABASE_URL=... npm run migrate -w @product-name/db`).
4. Build and start tagged images (`docker compose -f docker-compose.prod.yml up -d --build`).
5. Smoke test `GET /healthz`, `GET /readyz`, sign in with a test account, and run one journey on a test site.

## Rollback

1. Redeploy previous tagged container images.
2. Migrations are forward-only; destructive changes follow expand-then-contract so the previous image stays compatible.

## Backup and restore

Use `scripts/db-backup-restore.sh` with `DATABASE_URL` injected from the secret store. Never commit backup files.

## Key rotation

1. Add the new `MASTER_KEY` with incremented `MASTER_KEY_VERSION`.
2. Re-encrypt rows in `site_credentials`, `integrations`, and `alert_rules` using `packages/security` helpers.
3. Remove the retired key version after verification.

## Leaked secret response

1. Revoke the credential immediately at the provider.
2. Rotate `SESSION_SECRET` / `MASTER_KEY` / affected API keys.
3. Check `audit_logs` and access logs for unauthorized access.
4. Rewrite git history only with explicit owner approval.

## Crawler abuse report

1. Verify the reported target hostname and user agent (`PRODUCT_NAME-Bot/0.1`).
2. Pause the site immediately (`status = 'paused'`).
3. Review domain verification evidence and audit logs.
