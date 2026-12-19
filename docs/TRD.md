# TRD: PRODUCT_NAME

Version 0.1. Implements PRD.md. Do not add features that are not in the PRD.

## 1. Product constraints taken from the PRD

- Multi tenant SaaS, web only, enterprise customers.
- Core load: scheduled browser runs, error ingestion, AI analysis per finding.
- Data sensitivity: medium to high (site credentials, page content, stack traces).
- Scale is unknown. Design for hundreds of sites in MVP. Do not design for millions. No scale claim is made.
- Team size is small, so choose few moving parts.

## 2. Technology stack and reasons

| Layer | Choice | Reason | Trade off |
|---|---|---|---|
| Language | TypeScript everywhere | Shared types, fewer runtime bugs | Build step |
| API server | Node.js 22 LTS + Express 5 | Matches existing skill set, mature | Less structure than Nest; enforce structure with module rules |
| Validation | Zod | One schema for runtime and types | None significant |
| Database | PostgreSQL 16 | Relational data, constraints, row level security, JSONB | Needs migrations discipline |
| Migrations | node-pg-migrate (plain SQL files) | Explicit SQL, reviewable | Manual SQL |
| Queue and scheduling | Redis 7 + BullMQ | Retries, delayed jobs, repeatable jobs, concurrency control | Extra service |
| Browser runner | Playwright (Chromium) in Docker worker | Reliable, traces, network events | Heavy containers |
| Object storage | S3 compatible bucket (private); MinIO in local Docker Compose | Screenshots, traces, HAR | Signed URL handling |
| AI | Provider interface, default Anthropic API | Strong structured output and reasoning; swap without rewrite | Cost per analysis |
| Dashboard | React 18 + Vite + TypeScript + TanStack Query + React Router | Simple SPA behind login | No SSR needed |
| Marketing site | Astro static site | Fast, SEO friendly, no runtime | Second deploy target |
| Styling | CSS variables + CSS Modules (no UI kit defaults) | Avoids template look | More design work |
| Auth | Server sessions in PostgreSQL, Argon2id, GitHub OAuth | No JWT revocation issues | Session lookup per request |
| Email | Transactional provider via SMTP/API behind interface; Mailpit locally, provider chosen in Phase 8 | Verification, invites, alerts | Deliverability setup (SPF, DKIM, DMARC) |
| Logging | pino JSON logs with redaction | Structured, scrubbable | |
| Errors for our own app | Self hosted error reporting or provider; also dogfood the product | | |
| Tests | Vitest (unit), Supertest (API), Playwright Test (E2E), a seeded broken demo site | | |
| CI | GitHub Actions | Lint, typecheck, test, build, migration check, dependency audit | |
| Containers | Docker, one image per service | Matches existing skill set | |
| Hosting | Working assumption: single VPS with Docker Compose (decide in Phase 13) | Simple first | Manual scaling |

Rejected for MVP: microservices, Kubernetes, GraphQL, JWT sessions, a vector database, a custom LLM, a message broker other than Redis.

## 3. Architecture overview

```
Browser (dashboard SPA)  ->  API server (Express)  ->  PostgreSQL
                                   |                      ^
                                   v                      |
                               Redis (BullMQ) -> Worker: runner (Playwright)  -> Object storage
                                               -> Worker: analysis (AI)       -> LLM provider
                                               -> Worker: notifier (email, webhook, GitHub)
Marketing site (static) is separate and has no access to the API data.
```

Processes (one codebase, separate entry points):

1. `api`: HTTP, auth, CRUD, enqueue jobs. Never launches a browser.
2. `scheduler`: enqueues due runs. Single instance, idempotent job IDs.
3. `runner`: consumes `run` jobs, drives Playwright, writes results. Sandboxed container, no database admin rights, minimal network egress rules (see SSRF).
4. `analysis`: consumes `analysis` jobs, calls the LLM, writes `ai_analyses`.
5. `notifier`: consumes `notification` jobs: email, webhook, GitHub issue creation.

### 3.1 Data and request flow: run a journey

1. User clicks Run now. API checks session, membership role, site `verified`, journey has approved version.
2. API inserts `runs` row (`queued`) and enqueues job with `run_id`. Job ID equals run ID (prevents duplicates).
3. Runner loads run, re-checks site `verified` and hostname allow list, launches isolated browser context.
4. For each step it executes the action, records `run_steps`, listens to console, page errors, request failures and responses.
5. Artifacts upload to object storage; metadata rows saved.
6. Captured problems pass through the redactor, compute a fingerprint, upsert `findings`, insert `finding_occurrences`.
7. New or regressed findings enqueue `analysis` and `notification` jobs.
8. Run status is finalized: `passed`, `failed` or `errored`.

## 4. Modules and boundaries

Monorepo with workspaces:

```
/apps/api            Express app, routes, middleware
/apps/worker         runner, analysis, notifier, scheduler entry points
/apps/dashboard      React SPA
/apps/marketing      Astro site
/packages/db         migrations, query functions, RLS helpers
/packages/shared     Zod schemas, enums, types (single source for names)
/packages/agent      journey generator, triager, redactor, LLM interface
/packages/runner     Playwright step executor, detectors, fingerprinting
/packages/security   SSRF guard, crypto (envelope encryption), HMAC, token helpers
/packages/config     environment parsing and validation
```

Module rules:

- `apps/*` may import `packages/*`. Packages never import apps.
- Only `packages/db` talks to PostgreSQL.
- Only `packages/agent` talks to the LLM provider.
- Only `packages/security` implements crypto and URL safety. No custom crypto elsewhere.
- Enumerations come only from `packages/shared`.

## 5. API design

Base path `/api/v1`. JSON only. Errors use one format:

```json
{ "error": { "code": "FORBIDDEN", "message": "Human readable", "requestId": "..." } }
```

Codes: `VALIDATION_ERROR` (400), `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `RATE_LIMITED` (429), `INTERNAL` (500). Use 404 instead of 403 when revealing existence of another tenant's record would leak information.

Auth for browser clients: `HttpOnly`, `Secure`, `SameSite=Lax` session cookie plus CSRF token header on state changing requests.

| Operation | Method and path | Auth | Min role | Notes |
|---|---|---|---|---|
| Sign up | POST /auth/signup | none | | Rate limited, verification email |
| Verify email | POST /auth/verify-email | token | | |
| Sign in | POST /auth/login | none | | Rate limited, generic errors |
| Forgot password | POST /auth/forgot-password | none | | Rate limited, generic response, 1 hour single-use token |
| Reset password | POST /auth/reset-password | token | | Rate limited, single-use token, invalidates all sessions |
| GitHub OAuth | GET /auth/github, /auth/github/callback | none | | State parameter checked |
| Sign out | POST /auth/logout | session | any | Deletes session row |
| Current user | GET /me | session | any | |
| Create org | POST /orgs | session | verified user | |
| Members | GET/POST/PATCH/DELETE /orgs/:orgId/members | session | admin | Last owner rule |
| Invitations | POST /orgs/:orgId/invitations, POST /invitations/accept | session | admin / token | |
| Sites | GET/POST /orgs/:orgId/sites, PATCH/DELETE /sites/:siteId | session | admin to write, viewer to read | |
| Verification | POST /sites/:siteId/verification, POST /sites/:siteId/verification/check | session | admin | |
| Credentials | POST/DELETE /sites/:siteId/credentials | session | admin | Write only, never returned |
| Generate journeys | POST /sites/:siteId/journeys/generate | session | member | Verified site only |
| Journeys | GET/POST /sites/:siteId/journeys, PATCH /journeys/:id | session | member write, viewer read | |
| Versions | POST /journeys/:id/versions, POST /journey-versions/:id/approve | session | member / admin approve | Approve is admin (decision, confirm in review) |
| Run now | POST /journeys/:id/runs | session | member | Idempotency key supported |
| Runs | GET /sites/:siteId/runs, GET /runs/:id | session | viewer | |
| Artifact link | POST /artifacts/:id/link | session | member | 5 minute signed URL |
| Findings | GET /sites/:siteId/findings, GET /findings/:id, PATCH /findings/:id | session | viewer read, member write | |
| Re-run analysis | POST /findings/:id/analysis | session | member | Rate limited |
| GitHub integration | POST /orgs/:orgId/integrations/github, GET repos | session | admin | |
| Create issue | POST /findings/:id/github-issue | session | member | Idempotent |
| Alert rules | GET/POST/PATCH/DELETE /orgs/:orgId/alert-rules | session | admin | |
| Audit log | GET /orgs/:orgId/audit-logs | session | admin | Cursor pagination |
| Delete site or org | DELETE /sites/:id, DELETE /orgs/:id | session | admin / owner | Confirmation payload |
| Health | GET /healthz, GET /readyz | none | | No secrets in output |

Pagination: cursor based, `limit` max 100. Filtering by explicit allowed fields only. Reject unknown query parameters and unknown body fields (Zod `.strict()`).

## 6. Authentication and authorization

- Authentication proves identity. Authorization decides access. Both enforced on the server.
- Password hashing: Argon2id with parameters chosen by benchmark on production hardware.
- Session token: 32 random bytes, stored hashed (SHA-256) in `sessions`. Cookie holds the raw token only.
- Every request resolves user, then membership, then role for the target organization. The organization is derived from the target record in the database, never from a client supplied `org_id` alone.
- Defense in depth: PostgreSQL Row Level Security on tenant tables. The API sets `SET LOCAL app.current_org_id` inside each transaction. The application database role is not a superuser and does not bypass RLS.
- Roles and permission matrix: BACKEND_SCHEMA.md section 5.

## 7. Security requirements

### 7.1 SSRF and scanning safety (highest priority)

The product fetches user supplied URLs, so it is an SSRF risk by design.

- Only `https` and only the verified hostname (and optional verified subdomains) are allowed.
- Resolve DNS in the guard, reject loopback, link local, private (RFC 1918), unique local IPv6, and cloud metadata addresses (for example 169.254.169.254). Re-check after every redirect and pin the resolved IP for the request.
- Runner containers run with an egress policy that blocks internal networks, the database, Redis and cloud metadata endpoints. Browser has no access to the host filesystem.
- Browser contexts are isolated per run, destroyed after run. Downloads disabled. Max pages, max steps, max duration, max response size enforced.
- Crawler honors `robots.txt` by default. User agent string includes product name and a documentation URL.
- Per site and per organization rate limits for requests.

### 7.2 Secrets and credentials

- Environment variables only; validated at boot by `packages/config`. Application refuses to start with missing required values.
- Site test credentials and integration tokens use envelope encryption: AES-256-GCM data key per record, data keys wrapped by a master key from the secret manager or environment. `key_version` stored for rotation.
- Secrets are never logged, never returned by the API, never included in AI prompts, never stored in the browser.
- No privileged key in frontend code. Marketing site contains no secrets.

### 7.3 AI safety

- Page text, console messages and stack traces are untrusted input. Prompts place them in clearly delimited data blocks and the system prompt states they are data, not instructions.
- The LLM has no tools that write data. The application validates the model output against a Zod schema (summary, probable_cause, confidence, suggested_actions, suggested_patch). Invalid output is discarded and retried once.
- Redaction before AI: authorization headers, cookies, tokens, API key patterns, emails, phone numbers, long digit sequences, query string values. A redaction report is stored (counts only, not the removed values).
- Do not send full HTML or HAR to the model. Send a bounded evidence bundle (error, stack, failed request metadata, step name, small DOM excerpt).
- Store prompt version with every analysis for reproducibility. Cap tokens and cost per organization per day.
- Output rendered as text. Never render AI output as HTML.

### 7.4 Web security

- Validate every input server side with Zod. Parameterized queries only.
- CSRF protection for cookie sessions, strict CORS (dashboard origin only), security headers (CSP without `unsafe-inline` for scripts, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame protection).
- Rate limiting: login, signup, password reset, verification checks, generate journeys, analysis, webhook test.
- Webhook delivery signs the body with HMAC SHA-256 and a timestamp; receivers reject old timestamps.
- Dependency audit in CI. Lockfile committed. Pin Docker base image versions.

### 7.5 Data handling

| Data | Stored in | Retention (assumption) | Notes |
|---|---|---|---|
| Account data | PostgreSQL | Until account deletion | Passwords hashed only |
| Runs, steps, findings | PostgreSQL | 13 months findings, 90 days runs (editable later) | |
| Artifacts | Object storage, private | 30 days | Deleted by lifecycle rule and on site delete |
| AI analyses | PostgreSQL | With the finding | No raw prompts stored; store evidence reference and prompt version |
| Logs | Log platform | 30 days | No secrets, no personal data |
| Audit logs | PostgreSQL | 24 months | Append only |

Never log: passwords, tokens, cookies, authorization headers, full request bodies, credentials, AI prompts containing page content.

## 8. Reliability

- Jobs are idempotent: job ID is derived from run ID or finding ID.
- Retry policy: runner retries a failed step once, then marks run `failed`. System faults mark `errored` and the job retries up to 2 times.
- Dead letter queue visible to operators.
- PostgreSQL backups daily with a restore test before launch. Recovery objectives are targets to be documented in the runbook.
- Graceful shutdown: workers finish or release jobs.
- A timeout wraps every external call (LLM, GitHub, email, webhook).
- Circuit breaker around LLM calls so a provider outage does not block detection.

## 9. Observability of our own service

- Structured logs with request ID.
- Metrics: queue depth, run duration, run error rate, analysis latency, notification failures, API 5xx rate.
- Alerts on: queue backlog, worker crash loops, database connection errors, failed backups, certificate expiry.
- We run this product against our own marketing site and dashboard (dogfooding), with a separate watcher process as backup.

## 10. Testing

| Level | Coverage |
|---|---|
| Unit | Redactor, fingerprinting, SSRF guard, crypto helpers, Zod schemas, role checks |
| Integration | Every API route with each role, RLS behavior, queue to worker flow with a test database |
| End to end | Sign up, add site, verify (mock DNS), approve journey, run against seeded demo site, see finding, create GitHub issue (mock GitHub) |
| Security | Two account check, ID tampering, SSRF attempts (private IPs, redirects, DNS rebinding simulation), CSRF, rate limits, secret leakage grep on logs, prompt injection sample pages |
| AI evaluation | Fixed set of seeded faults with expected categories and causes; track precision on a labelled set; review manually before each prompt change |
| Accessibility | Automated checks plus manual keyboard pass on core flows |

A demo target site (small e-commerce store with login, search, cart and checkout) with switchable seeded faults (broken button, 500 on API, JS exception, missing text) is part of the repo and used by CI. It is clearly labeled as a test fixture and never shown as a customer.

## 11. Environments and deployment

- Environments: `local`, `staging`, `production`. Different credentials and databases for each.
- Configuration through environment variables. A `.env.example` is committed without values.
- Migrations run in CI against a clean database and a copy of the previous schema. Production migrations are forward only; destructive changes use expand then contract.
- Build produces Docker images. Deploy by pulling tagged images. Keep previous image for rollback.
- Domain, TLS (automatic certificates), HSTS, redirect www and apex consistently.
- Smoke test after deploy: health endpoints, sign in with a test account, run one journey against the demo site.
- Rollback: redeploy previous image; migrations are backward compatible for one version.

## 12. Technical risks

| Risk | Mitigation |
|---|---|
| Playwright cost and memory | Concurrency caps, one context per run, container memory limits, queue priority |
| Bot protection on customer sites blocks us | Documented allow list for our user agent and IPs; clear error "blocked by site" instead of false failure |
| Flaky selectors | Prefer role and text locators; retry once; show flaky label |
| LLM cost spikes | Per org daily budget, caching by fingerprint, only analyze new or regressed findings |
| Single region outage | Accepted for MVP; documented |

## 13. Unresolved technical decisions (ask before locking)

- T-1: Hosting platform (decide in Phase 13; working assumption is a single VPS with Docker Compose).
- T-2: Email provider (pick in Phase 8; Mailpit container used for local development).
- T-3: GitHub App decided (least privilege, issues write only on selected repositories; replaces OAuth App option).
- T-4: Secret manager vs environment only for the master key in MVP.
- T-5: Anthropic model choice and budget per organization.
