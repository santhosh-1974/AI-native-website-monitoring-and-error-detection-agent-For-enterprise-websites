# MVP Acceptance Criteria Evidence

| Story | Status | Evidence |
|---|---|---|
| US-01 Sign up, verify, sign in, password reset, GitHub OAuth | Automated pass | `apps/api/src/api.test.ts`, `packages/security/src/security.test.ts` |
| US-02 Create organization | Automated pass | `apps/api/src/api.test.ts`, `packages/db/src/rls.test.ts` |
| US-03 Add site (HTTPS, SSRF rejection, duplicate check) | Automated pass | `apps/api/src/sites.test.ts`, `packages/security/src/security.test.ts` |
| US-04 Verify domain ownership and `assertSiteVerified` | Automated pass | `apps/api/src/sites.test.ts` |
| US-05 Journeys, versions, admin approval, AI generation, encrypted credentials | Automated pass (mock LLM/crawler) | `apps/api/src/full-flow.test.ts`, `packages/agent/src/agent.test.ts` |
| US-06 Run on demand and duplicate click dedup | Automated pass | `apps/api/src/full-flow.test.ts` |
| US-07 Schedule runs (skip active, skip paused) | Automated pass | `apps/api/src/full-flow.test.ts` |
| US-08 Detect problems + third-party allow list | Automated pass | `packages/runner/src/runner.test.ts`, `apps/api/src/full-flow.test.ts` |
| US-09 Run detail and artifact signed links (role rules) | Automated pass | `apps/api/src/full-flow.test.ts` |
| US-10 Deduplicated findings, regression, D-10 auto-resolve (3 passes) | Automated pass | `apps/api/src/full-flow.test.ts`, `packages/runner/src/runner.test.ts` |
| US-11 AI analysis with redaction, disclaimer, retry, budget, breaker | Automated pass (mock LLM) | `apps/api/src/full-flow.test.ts`, `packages/agent/src/agent.test.ts` |
| US-12 GitHub App issue creation (idempotent, user-initiated) | Automated pass (mock GitHub) | `apps/api/src/full-flow.test.ts` |
| US-13 Alerts (email + HMAC-signed webhook, SSRF guard, dedup) | Automated pass | `apps/api/src/full-flow.test.ts`, `packages/security/src/security.test.ts` |
| US-14 Team, roles, invitations, last owner rule | Automated pass | `apps/api/src/api.test.ts`, `packages/db/src/rls.test.ts` |
| US-15 Append-only audit log | Automated pass | `packages/db/src/rls.test.ts`, `apps/api/src/api.test.ts` |
| US-16 Delete site and org deletion request | Automated pass | `apps/api/src/sites.test.ts`, `apps/api/src/orgs.ts` |
| US-17 Public pages, legal drafts, banned pattern scan | Automated pass (draft legal text) | `apps/marketing/public/*`, `scripts/banned-pattern-scan.mjs` |

## Items requiring real external services / human action

- Live Playwright Chromium run inside Docker runner container with egress firewall.
- Live Anthropic API evaluation with real `ANTHROPIC_API_KEY`.
- Real GitHub App private test repository issue creation test.
- Transactional email provider selection and DNS SPF/DKIM/DMARC records.
- Qualified lawyer review of `/privacy` and `/terms` copy.
- Custom domain, TLS, VPS deployment, production smoke test, and human copy review.
