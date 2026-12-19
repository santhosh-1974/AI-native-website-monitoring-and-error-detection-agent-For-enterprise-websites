# Security Audit Summary

## Controls verified by automated tests

- **Tenant isolation and RLS:** All 19 tenant/membership/org tables have `ENABLE` and `FORCE ROW LEVEL SECURITY`. Runtime role `app_user` has `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`. Cross-tenant API calls return `404`.
- **Two real RLS bugs found and fixed during Phase 1:**
  1. `memberships_insert` policy self-subquery executed under `app_user` RLS and failed to see existing members; fixed with narrow `SECURITY DEFINER` `org_has_members(uuid)`.
  2. `FORCE ROW LEVEL SECURITY` blocked `app_owner`-owned `SECURITY DEFINER` lookup helpers; fixed by granting `BYPASSRLS` strictly to `app_owner` (never used at runtime) while `app_user` remains `NOBYPASSRLS`.
- **SSRF protection:** Strict HTTPS-only validator, DNS resolution check blocking RFC1918/loopback/link-local/metadata/IPv6 private ranges, manual redirect hop re-check (blocks DNS rebinding on redirects), tested in `packages/security/src/security.test.ts`.
- **Authentication & CSRF:** Argon2id password hashing, SHA-256 hashed opaque session tokens, 14-day idle and 30-day absolute expiry, single-use 1-hour password reset invalidating all sessions, OAuth `state` check, double-submit CSRF verification on authenticated state-changing routes, rate limiting.
- **Cryptography:** AES-256-GCM envelope encryption per record with `key_version`, HMAC-SHA256 webhook signatures with 5-minute replay guard, timing-safe comparisons.
- **Secret and log redaction:** `pino` redaction paths verified by canary leakage test; `packages/agent` redactor removes headers, tokens, emails, phones, long digits, and query values before LLM calls; `scripts/secret-scan.mjs` runs in Husky pre-commit and CI.
- **Dependencies:** `npm audit --audit-level=high` reported `0 vulnerabilities` (upgraded `zod` from `3.25.76` to `4.6.7` in Phase 0 to fix `GHSA-mrhx-c7xc-m3w5`).

## Remaining manual / infrastructure checks before production

- External security header/CSP scanner against the live domain.
- Container network egress firewall rules blocking DB/Redis/metadata from the Playwright runner container.
- Live penetration test (ID tampering, open redirect, webhook SSRF) on staging.
- Separate staging and production credentials in a secret manager.
