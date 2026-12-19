# Project Index and Shared Glossary

Working name: **PRODUCT_NAME** (open decision D-01). Replace everywhere once chosen.

One sentence: I am building an AI-native website monitoring and error detection agent for enterprise web teams so they can find, understand and fix broken user journeys on their websites without writing and maintaining test scripts by hand.

## Documents (read in this order)

| File | Purpose |
|---|---|
| PRD.md | What and why. Users, scope, stories, acceptance criteria |
| TRD.md | How. Stack, architecture, modules, API, security, deployment |
| APP_FLOW.md | Screens, decisions, error paths, Mermaid diagrams |
| UI_UX_BRIEF.md | Visual rules, screen specs, states, accessibility, banned patterns |
| BACKEND_SCHEMA.md | Tables, relationships, constraints, permissions, RLS |
| execution.md | Phase by phase build plan with exit conditions and launch gate |
| AGENTS.md | Rules the coding agent must follow |

## Rules for keeping documents in agreement

1. Update the source document first. Then update downstream documents.
2. Story IDs (US-xx) are used in every document and every test.
3. The AI coding tool must never silently change product, architecture or schema. It must stop and ask.
4. All names below are fixed. Do not invent synonyms.

## Shared glossary (fixed names)

| Term | Meaning |
|---|---|
| Organization | A tenant. Owns all data. Table `organizations` |
| Site | One monitored website (one hostname). Table `sites` |
| Journey | A named user path on a site, for example "Checkout". Table `journeys` |
| Journey version | An immutable list of steps. Only an approved version runs. Table `journey_versions` |
| Run | One execution of one journey version. Table `runs` |
| Finding | A deduplicated problem detected in runs. Table `findings` |
| Occurrence | One sighting of a finding inside a run. Table `finding_occurrences` |
| Analysis | AI generated triage for a finding. Table `ai_analyses` |
| Artifact | Screenshot, trace or HAR file from a run. Table `artifacts` |
| Agent | The AI components: journey generator and finding triager |

### Fixed enumerations

- Roles: `owner`, `admin`, `member`, `viewer`
- Site status: `pending_verification`, `verified`, `paused`
- Journey status: `draft`, `active`, `archived`
- Run status: `queued`, `running`, `passed`, `failed`, `errored`, `canceled`
- Run trigger: `manual`, `schedule`
- Finding status: `open`, `acknowledged`, `resolved`, `ignored`
- Finding severity: `critical`, `high`, `medium`, `low`
- Finding category: `js_exception`, `console_error`, `network_failure`, `http_error`, `assertion_failure`, `performance`, `accessibility`, `broken_link`
- Confidence: `low`, `medium`, `high`

`failed` means the site misbehaved (assertion or error found). `errored` means our system failed to run the journey. Never mix these.

## Decision log

| ID | Decision | Status |
|---|---|---|
| D-01 | Product name: keep `PRODUCT_NAME` for now, replace in one pass later | Confirmed (placeholder) |
| D-02 | Stack: npm workspaces, TypeScript, Node.js 22, Express 5, PostgreSQL 16, Redis 7, Playwright, React, Astro. Local Docker Compose adds Mailpit (email) and MinIO (S3-compatible storage) | Approved |
| D-03 | MVP creates GitHub issues with suggested fix text. Draft pull requests come after launch | Approved |
| D-04 | Marketing site is a separate static app (Astro) from the dashboard (React) | Approved |
| D-05 | MVP login: email and password (including password reset) plus GitHub OAuth. SAML SSO is post-MVP but data model is ready | Approved |
| D-06 | LLM provider behind an internal interface. Anthropic API is default; model name from environment variable | Approved |
| D-07 | Domain ownership must be verified before any scan runs | Fixed, security requirement |
| D-08 | Customer segment: e-commerce first. `fixtures/demo-site` is a small store with login, search, cart and checkout, with switchable seeded faults | Approved |
| D-09 | Approve journey version: `admin` and `owner` only. Trace and HAR download: `member` and above (`viewer` sees screenshots only) | Approved |
| D-10 | Findings auto-resolve after 3 consecutive passing runs of the journey that produced them (3 is an assumption) | Approved |
| D-11 | Password reset is in MVP (`POST /auth/forgot-password`, `POST /auth/reset-password`) with 1 hour single-use tokens, generic response, rate limits, and session invalidation | Approved |
| D-12 | GitHub integration uses a GitHub App (not OAuth App). MVP alerts are email plus signed generic webhook only (no Slack app). Real email provider picked in Phase 8; hosting decided in Phase 13 (working assumption: single VPS with Docker Compose) | Approved |
| D-13 | `notifications` deduplication uses nullable `run_id` FK with `UNIQUE (alert_rule_id, finding_id, event, run_id)`. Roles `app_owner` and `app_user` are created in a bootstrap step before migrations | Approved |

## Open questions for you

1. Final product name and domain name (keeping `PRODUCT_NAME` for now).
2. Hosting region and data residency needs (India, EU, US)? Decided later based on customer data residency.
3. Pricing model (affects usage limits, not MVP code).
4. Real transactional email provider (pick in Phase 8; Mailpit used locally).
5. Final hosting platform (decide in Phase 13; working assumption is a single VPS with Docker Compose).

## Extra items included

- AGENTS.md for the coding agent.
- Launch gate checklist inside execution.md (your non negotiable list).
- Security test list inside TRD.md.
- No invented statistics anywhere. Any number in these documents is a design target, not a market claim.
