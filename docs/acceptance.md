# MVP Acceptance Criteria Evidence

Status summary: **Phases 0 to 3 verified locally (not yet confirmed on GitHub Actions CI or PostgreSQL 16 Docker). Phases 4 to 14 are NOT COMPLETE.**

Note: database tests ran against a local temporary PostgreSQL 18.4 cluster (Docker Desktop was not running). Re-verify on `postgres:16.8-alpine` via Docker Compose / GitHub Actions CI.

| Story | Status | Evidence / gap |
|---|---|---|
| US-01 Sign up, verify, sign in, password reset, GitHub OAuth | PARTIAL (GitHub OAuth mocked; email in-memory) | `apps/api/src/api.test.ts` ran against real local PG 18.4; real SMTP/Mailpit and live GitHub OAuth NOT VERIFIED. |
| US-02 Create organization | Automated pass (local PG 18.4) | `apps/api/src/api.test.ts`, `packages/db/src/rls.test.ts`. CI PG 16 pending. |
| US-03 Add site (HTTPS, SSRF rejection, duplicate check) | Automated pass (local PG 18.4) | `apps/api/src/sites.test.ts`, `packages/security/src/security.test.ts`. |
| US-04 Verify domain ownership and `assertSiteVerified` | PARTIAL (DNS TXT mocked; HTTP file not tested live) | `apps/api/src/sites.test.ts` verified guard & flow with mock `DnsTxtResolver`; live DNS TXT and live HTTP file fetch NOT VERIFIED. |
| US-05 Journeys, versions, admin approval, AI generation, encrypted credentials | PARTIAL / MOCKED | Schema/RBAC/immutability/encryption tested in `full-flow.test.ts`; AI generation & crawl used mocks only. NOT VERIFIED end to end. |
| US-06 Run on demand and duplicate click dedup | NOT VERIFIED | API creates DB row and uses `MemoryRunQueue`; no real BullMQ queue or Playwright browser run yet. |
| US-07 Schedule runs (skip active, skip paused) | NOT VERIFIED | `scheduleDueRuns` DB query tested directly; no live scheduler worker running. |
| US-08 Detect problems + third-party allow list | NOT VERIFIED | Unit tests with synthetic events only (`packages/runner/src/runner.test.ts`); no real Playwright capture yet. |
| US-09 Run detail and artifact signed links (role rules) | NOT VERIFIED | API ACLs and HMAC URLs tested with `MemoryArtifactStorage`; no real Playwright screenshots/trace/HAR or MinIO/S3 yet. |
| US-10 Deduplicated findings, regression, D-10 auto-resolve (3 passes) | PARTIAL | DB logic tested with synthetic problems in `full-flow.test.ts`; NOT VERIFIED from real browser runs against `fixtures/demo-site`. |
| US-11 AI analysis with redaction, disclaimer, retry, budget, breaker | NOT VERIFIED | Mock LLM only. Live Anthropic evaluation not run (`docs/ai-eval.md`). |
| US-12 GitHub App issue creation (idempotent, user-initiated) | NOT VERIFIED | Mock `GitHubClient` only. No real GitHub App HTTP client or private test repo issue yet. |
| US-13 Alerts (email + HMAC-signed webhook, SSRF guard, dedup) | PARTIAL | DB dedup and mock-fetch HMAC signing tested; real Mailpit/SMTP sender and live notifier worker NOT VERIFIED. |
| US-14 Team, roles, invitations, last owner rule | Automated pass (local PG 18.4) | `apps/api/src/api.test.ts`, `packages/db/src/rls.test.ts`. |
| US-15 Append-only audit log | Automated pass (local PG 18.4) | `packages/db/src/rls.test.ts`, `apps/api/src/api.test.ts`. |
| US-16 Delete site and org deletion request | PARTIAL | Site cascade + `MemoryArtifactStorage` cleanup tested; org 30-day hard-delete worker and S3 cleanup NOT implemented. |
| US-17 Public pages, legal drafts, banned pattern scan | DRAFT (NOT VERIFIED) | Marketing pages exist as drafts (`noindex, nofollow`). Cannot claim shipped features until real dashboard, runner, and real screenshots exist. |

## Required before Phase 4B exit

- Real Playwright Chromium `JourneyExecutionDriver` against `fixtures/demo-site`.
- Real BullMQ/Redis queue and runner worker (`job ID = run ID`).
- Real S3 storage client (MinIO locally) and SMTP sender (Mailpit locally).
- Live `apps/api/src/index.ts` wired to real adapters (no `Memory*` in production wiring).
- Runner Docker image with egress firewall rules and test proving it cannot reach Postgres, Redis, RFC1918, or `169.254.169.254`.
- All 4 seeded faults detected as 1 finding each; fault off gives `passed`; 10 repeated runs give 1 finding with count 10.
