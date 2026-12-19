# execution.md: Build Plan for PRODUCT_NAME

Source of truth: README.md, PRD.md, TRD.md, APP_FLOW.md, UI_UX_BRIEF.md, BACKEND_SCHEMA.md, AGENTS.md.

## How to use this file

1. Work one phase at a time. Do not start a phase until the previous phase exit condition is met.
2. Inside a phase, work one task at a time. Before coding, the agent states: the task, files to change, database changes, security sensitive operations, tests to run. Wait for approval on anything broad.
3. If a document is wrong or silent, stop and ask. Do not guess. Update the document first, then the code.
4. Every phase ends with: tests run, results reported, known risks listed, documents updated.
5. Each task references story IDs from PRD.md.

Time estimates are intentionally not given because they depend on your hours per week. Add your own after Phase 0.

---

## Phase 0: Foundation

**Goal:** a runnable empty monorepo with quality gates.

Tasks:
- 0.1 Create repository, monorepo workspaces as in TRD section 4, TypeScript strict config.
- 0.2 `packages/config`: environment parsing with Zod, boot fails on missing variables. Commit `.env.example` (no values).
- 0.3 ESLint, Prettier, typecheck, Vitest, commit hooks.
- 0.4 Docker Compose for local PostgreSQL and Redis.
- 0.5 GitHub Actions: install, lint, typecheck, test, build, `npm audit`, secret scan.
- 0.6 Copy AGENTS.md and documents into `/docs`.
- 0.7 Create `packages/shared` with all enumerations from README.md.

Files: root config, `/packages/*` skeletons, `/.github/workflows`.

Tests: CI passes on an empty test; config validation unit test.

**Exit:** `npm run dev` starts api and dashboard placeholders; CI is green; no secrets committed.

---

## Phase 1: Database and tenancy core

**Goal:** schema, migrations and RLS exactly as BACKEND_SCHEMA.md.

Tasks:
- 1.1 Migration tooling and migration `0001` from BACKEND_SCHEMA.md section 3 (split into logical migrations if preferred).
- 1.2 Database roles `app_owner`, `app_user`; RLS policies and `FORCE ROW LEVEL SECURITY`.
- 1.3 `packages/db`: transaction helper that sets `app.current_org_id`, typed query functions.
- 1.4 Seed script for development with synthetic data only.
- 1.5 Access boundary tests 9.1 to 9.9 that can already run at SQL level.

**Exit:** migration runs on a clean database and on CI; SQL level isolation tests pass; `app_user` cannot bypass RLS.

---

## Phase 2: Authentication and organizations (US-01, US-02, US-14 partial)

Tasks:
- 2.1 Signup, email verification, login, logout, session middleware, CSRF, rate limits.
- 2.2 Argon2id hashing, session token hashing, generic error messages.
- 2.3 GitHub OAuth login with state parameter.
- 2.4 Organization creation, membership lookup middleware, role guard helper.
- 2.5 Invitations (create, accept, expire), last owner rule.
- 2.6 Audit log writer and first events.

Tests: unit for hashing and tokens; integration for every route per role; brute force rate limit test; session expiry test; two account isolation test on organizations.

**Exit:** a user can sign up, verify, create an organization, invite another user; unauthenticated access to private routes returns 401; no secrets in logs (log grep test).

---

## Phase 3: Sites and domain verification (US-03, US-04, US-16 partial)

Tasks:
- 3.1 `packages/security`: URL validator, SSRF guard (DNS resolution, IP range blocklist, redirect re-check), unit tests with attack fixtures.
- 3.2 Site CRUD endpoints with role rules.
- 3.3 Verification token generation, DNS TXT checker, HTTP file checker, expiry.
- 3.4 Central guard function `assertSiteVerified(siteId)` used by every run, crawl and generate path (server and worker).
- 3.5 Delete site with cascade and artifact cleanup hook (stub storage for now).

Tests: SSRF tests (127.0.0.1, 10.x, 169.254.169.254, IPv6 loopback, redirect to private, DNS returning private IP); unverified site cannot run anything.

**Exit:** a verified site exists in the demo organization; every unverified path returns `SITE_NOT_VERIFIED`.

---

## Phase 4: Vertical slice: manual journey to run result (US-05 manual part, US-06, US-09 core)

**Goal:** one complete journey from UI to browser to database. No AI yet.

Tasks:
- 4.1 Journey and version endpoints, Zod step schema, approve version (admin).
- 4.2 Queue setup (BullMQ), run creation with idempotency key, job ID equals run ID.
- 4.3 Runner worker container: Playwright, isolated context per run, step executor for `goto`, `click`, `fill`, `assert_text`, `assert_url`, `wait_for`, limits for time and steps.
- 4.4 Object storage client, screenshot upload, artifact rows, signed link endpoint with permission check.
- 4.5 Dashboard shell with design tokens from UI_UX_BRIEF.md: sign in, site overview, journey editor (basic), run detail.
- 4.6 Demo target site (separate small app in repo `/fixtures/demo-site`) with switchable seeded faults.

Tests: end to end test (Playwright Test) that creates a journey against the demo site and sees `passed`; with fault enabled sees `failed`; runner egress test (cannot reach database).

**Exit:** manual Run now works end to end on the demo site; screenshots visible; role rules verified. Stop and review the design of this slice before continuing.

---

## Phase 5: Detection and findings (US-08, US-10)

Tasks:
- 5.1 Detectors: page errors, console errors, request failures, HTTP 4xx and 5xx first party, assertion failures. Third party allow list setting.
- 5.2 Redactor (`packages/agent`): headers, cookies, tokens, emails, long digits, query values. Unit tests with fixtures, including a secret leakage test.
- 5.3 Fingerprint function and tests (must match, must differ fixtures).
- 5.4 Upsert findings, insert occurrences, severity rules, regression detection, status changes.
- 5.5 Retry once before marking `failed`; flaky label.
- 5.6 Findings list and detail pages (evidence only, no AI yet).

Tests: each seeded fault in the demo site produces exactly one finding; ten repeated runs still one finding with count 10; resolved then reappearing becomes regressed.

**Exit:** G-2 and G-3 demonstrated on the demo site.

---

## Phase 6: AI analysis (US-11)

Tasks:
- 6.1 LLM interface and Anthropic provider; model from environment; timeouts; circuit breaker; per organization daily budget.
- 6.2 Evidence bundle builder (bounded size) passing through the redactor.
- 6.3 Prompt with untrusted data delimiters; Zod validated output; one retry on invalid output; prompt version constant.
- 6.4 Analysis worker, store `ai_analyses`, UI section with confidence and "AI suggestion" label, retry button.
- 6.5 Evaluation set: seeded faults with expected category and cause keywords; prompt injection fixtures (page text that tries to give instructions).

Tests: injection fixtures do not change output schema or trigger any action; AI outage leaves finding page usable; budget exceeded shows clear message.

**Exit:** evaluation results recorded in `/docs/ai-eval.md`; reviewed manually.

---

## Phase 7: AI journey generation (US-05 AI part)

Tasks:
- 7.1 Crawler (same hostname only, robots.txt, page and time limits, SSRF guard) producing a bounded site map and page summaries.
- 7.2 Generator that proposes journeys as structured steps from the site map and optional goal text; output validated with the same step schema; no credentials in prompts.
- 7.3 Generation progress UI, proposals review, approval flow.
- 7.4 Credentials storage (envelope encryption), `credential_ref` in steps, write only UI.

Tests: unverified site rejected; generated steps for off-site URLs rejected; credentials never appear in API responses, logs or prompts (automated grep and contract tests).

**Exit:** on the demo site, the agent proposes at least one valid journey that an admin approves and that runs successfully.

---

## Phase 8: Scheduling and alerts (US-07, US-13)

Tasks:
- 8.1 Scheduler with idempotent repeatable jobs; skip if a run is active; pause behavior.
- 8.2 Alert rules CRUD, notification creation on opened, regressed, severity increase, resolved.
- 8.3 Email sender and signed webhook sender with retries and backoff; delivery status UI.
- 8.4 Email domain setup (SPF, DKIM, DMARC) on the real domain.

Tests: one alert per event; webhook signature verified by a test receiver; failing receiver shows attempts and errors.

**Exit:** scheduled runs execute on the demo site and alert once per new finding.

---

## Phase 9: GitHub integration (US-12)

Tasks:
- 9.1 GitHub App (preferred) or OAuth app with least privilege (issues write only on selected repositories).
- 9.2 Encrypted token or installation storage; reconnect flow; status `needs_attention`.
- 9.3 Create issue from finding (idempotent), content template with evidence links and labeled AI suggestion.
- 9.4 Mock GitHub for tests.

Tests: second click returns existing link; revoked token shows reconnect; nothing is created without user action.

**Exit:** a real issue is created in a private test repository from a demo finding.

---

## Phase 10: Dashboard completion and team features (US-14, US-15, US-16)

Tasks:
- 10.1 Dashboard home, site overview, runs list, filters in URL.
- 10.2 Team page, role changes, audit log page, organization deletion flow.
- 10.3 Empty, loading, error states on every screen (APP_FLOW section 7).
- 10.4 Accessibility pass: keyboard, focus, contrast, screen reader on core flows.
- 10.5 Retention jobs (artifacts, runs, tokens, sessions).

Tests: full APP_FLOW section 8 access path list; accessibility automated checks plus manual notes.

**Exit:** every PRD acceptance criterion for US-01 to US-16 has a passing test or a written manual result in `/docs/acceptance.md`.

---

## Phase 11: Marketing site and legal pages (US-17)

Tasks:
- 11.1 Astro project with design tokens and fonts self hosted.
- 11.2 Pages: Home, Product, Security, Contact, Privacy policy, Terms and conditions, 404.
- 11.3 Real screenshots from the real dashboard with demo data labels.
- 11.4 Copy written by a human following UI_UX_BRIEF.md rules 1 to 14; every claim verified against the shipped product.
- 11.5 Privacy policy and terms drafted for actual behavior, then reviewed by a qualified lawyer.
- 11.6 SEO basics: titles, descriptions, canonical, `robots.txt`, `sitemap.xml`, Open Graph image.
- 11.7 Favicon set and web manifest.
- 11.8 Footer links to Privacy and Terms; sign up form links to both.

Tests: banned pattern scan (see section "Automated banned pattern checks" below); link checker; Lighthouse style checks for accessibility and performance (record results, do not publish as marketing claims).

**Exit:** all pages complete, no placeholder text, banned pattern scan clean.

---

## Phase 12: Security hardening

Tasks:
- 12.1 Run the AI security audit prompt (prompt 16 in your vibe coding guide) and then review findings manually.
- 12.2 Dependency audit, lockfile review, base image pinning.
- 12.3 Security headers and CSP verified with an external header checker.
- 12.4 Re-run all two account tests, SSRF suite, rate limit tests, secret leakage greps.
- 12.5 Rotate and separate staging and production credentials; confirm no development keys in production.
- 12.6 Penetration style manual tests: ID tampering, CSRF, session fixation, open redirect, webhook SSRF.
- 12.7 Backup and restore rehearsal.

**Exit:** no open critical or high issues; restore test documented.

---

## Phase 13: Deployment

Tasks:
- 13.1 Choose hosting (TRD T-1), provision production and staging.
- 13.2 Production build, environment variables in the platform secret store, migrations, health checks.
- 13.3 Domain and TLS: see launch gate.
- 13.4 Monitoring and alerts for our own service (TRD section 9). Point our own product at our own site.
- 13.5 Runbook: deploy, rollback, restore, rotate keys, handle a leaked secret, handle abuse report about our crawler.
- 13.6 Smoke test after deploy and rollback test.

**Exit:** staging and production pass smoke tests; rollback verified.

---

## Phase 14: Launch gate and final audit

### Launch gate (all boxes must be checked, no exceptions)

- [ ] Custom domain connected for marketing site, dashboard (for example `app.` subdomain) and API; HTTPS valid; www and apex redirect rules correct
- [ ] Favicon added (SVG, 32x32, 180x180, 192, 512) and shows in browser tab on every page
- [ ] "Made with AI" tag, builder badge or any watermark removed (search the built output, not only the source)
- [ ] Privacy policy page live at `/privacy`, linked in footer and sign up form, reviewed by a qualified lawyer, with real "Last updated" date
- [ ] Terms and conditions page live at `/terms`, linked in footer and sign up form, reviewed by a qualified lawyer
- [ ] No purple gradients, no gradients at all
- [ ] No pill shaped buttons (all radius 6px or less)
- [ ] No fake reviews, fake metrics, fake customer logos, fake customer counters
- [ ] Hero text states what the product does; no vague slogans
- [ ] No emoji used as icons
- [ ] No em dashes anywhere in site text, emails or UI strings
- [ ] No scroll triggered animation; reduced motion respected
- [ ] No AI generated photos or illustrations; screenshots are real
- [ ] No AI sounding copy; human review done
- [ ] No cursor animation or custom cursor
- [ ] No placeholder text on any page
- [ ] Security contact email and crawler user agent published
- [ ] Email sending domain has SPF, DKIM, DMARC
- [ ] Backups run and a restore was tested
- [ ] Production smoke test passed; rollback known
- [ ] Two account isolation test passes in production configuration
- [ ] All PRD acceptance criteria evidence stored in `/docs/acceptance.md`

### Automated banned pattern checks (add to CI for marketing and dashboard)

Fail the build if the built output or source contains:

- the character `—` (em dash) in user visible strings (also check `&mdash;` and `&#8212;`)
- CSS `linear-gradient(`, `radial-gradient(`, `conic-gradient(`
- `border-radius` values above 6px, or `9999px`, or `rounded-full` classes on buttons
- emoji characters in HTML text nodes used as icons (Unicode emoji ranges) outside user generated content
- strings: `Lorem ipsum`, `Made with`, `Built with`, `Powered by` builder badges, `Coming soon`
- `cursor:` custom image values, `mousemove` listeners in marketing code
- `IntersectionObserver` or scroll listeners that apply animation classes (review manually if flagged)
- the word list: seamless, supercharge, cutting-edge, leverage, unlock, elevate, empower, delve, revolutionize

Manual review is still required because scripts cannot judge truthfulness or tone.

### Final production audit

Run the final audit prompt (prompt 20 in your guide) against the whole repository, then do the manual checks. Verdict must be READY or READY WITH WARNINGS where each warning is accepted in writing. NOT READY blocks launch.

---

## Post-MVP backlog (do not build before launch)

- Draft pull requests with suggested patch (decision D-03)
- SAML SSO and SCIM
- Slack app, Jira integration
- Visual regression
- Real user monitoring snippet
- Multi region probes
- Dark theme
- Billing

## Risk register to review at the end of each phase

| Risk | Check |
|---|---|
| Scope creep | Any feature not in PRD must be approved before work |
| Secret exposure | Run secret scan and log grep |
| Cross tenant access | Two account test |
| Unverified scanning | Guard tests |
| AI cost or abuse | Budgets and rate limits |
| Design drift | Banned pattern scan and design checklist |
