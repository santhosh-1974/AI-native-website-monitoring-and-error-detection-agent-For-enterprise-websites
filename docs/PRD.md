# PRD: PRODUCT_NAME

Version 0.1 (draft for approval). Terms follow README.md glossary.

## 1. Product summary

I am building an AI-native website monitoring and error detection agent for enterprise web teams so they can find, understand and fix broken user journeys on their websites without writing and maintaining test scripts by hand.

The product does four things:

1. **Learns a site.** The agent crawls a verified site and proposes user journeys (login, search, checkout, form submit) in plain language. A human reviews and approves them.
2. **Watches continuously.** Approved journeys run on a schedule in real browsers. The system records JavaScript exceptions, console errors, failed network calls, HTTP errors and failed assertions.
3. **Explains problems.** Each deduplicated finding gets an AI analysis: summary, probable cause, confidence, suggested next actions.
4. **Hands off to engineers.** A finding can become a GitHub issue that contains evidence and suggested fix text. Humans decide what to do.

## 2. Primary user

**Web platform engineer or QA lead at a company with a large public website or web app.**

- Context: owns uptime and quality of customer-facing web experiences, deploys several times a week.
- Technical comfort: high. Reads stack traces, uses GitHub daily.
- Task: know within minutes when a deployment broke a real user path, and know where to look.

Secondary users (MVP, limited): engineering manager (read dashboards), on-call engineer (receives alerts). Both use the same roles defined below.

## 3. Problem and current workaround

- Uptime pings say a page returns 200 while checkout is broken.
- Hand written end to end test suites break when the UI changes and need constant maintenance.
- Error trackers only see errors that real users already hit, and only on code instrumented with their SDK.
- Teams find broken flows through customer complaints.

Current workaround: a mix of ping monitors, a fragile Playwright or Cypress suite, an error tracking tool, and manual checks after releases. This is insufficient because none of them continuously verify real journeys, and none explain the cause in plain language.

No market statistics are claimed in this document.

## 4. Goals and success measures (design targets, to be measured after launch)

| ID | Goal | Measure |
|---|---|---|
| G-1 | Fast first value | A new user with a verified site gets a first approved journey and first completed run in under 15 minutes |
| G-2 | Useful detection | A deliberately broken test site (seeded faults) has every seeded fault detected within two scheduled runs |
| G-3 | Low noise | Repeated occurrences of one problem create one finding and one alert, not many |
| G-4 | Actionable output | A finding detail page shows evidence (screenshot, step, error) and an analysis without leaving the page |
| G-5 | Safe by default | No scan ever runs against an unverified domain; no cross organization data access (verified by tests) |

## 5. MVP scope

Included:

- Accounts, organizations, four roles (US-01, US-02, US-14)
- Add site and verify domain ownership (US-03, US-04)
- AI proposed journeys, human review and approval, manual editing of steps (US-05)
- Run a journey on demand and on a schedule (US-06, US-07)
- Detection of error categories listed in glossary except `accessibility` and `performance` which are limited (see 5.1) (US-08)
- Run detail with step timeline and artifacts (US-09)
- Deduplicated findings with lifecycle (US-10)
- AI analysis per finding (US-11)
- GitHub issue creation (US-12)
- Alerts by email and generic webhook (US-13)
- Audit log (US-15)
- Data deletion on request by owner (US-16)
- Marketing site with privacy policy and terms pages

### 5.1 Limited categories in MVP

- `performance`: record load time and Largest Contentful Paint per page visit; raise a finding only if a configured threshold is crossed. Default thresholds are an assumption, owner editable.
- `accessibility`: run an automated rule set on each visited page and report serious violations only. Automated checks cannot prove accessibility; the UI must say so.

## 6. Out of scope for version 1

- Native mobile app testing
- Load and stress testing
- Real user monitoring SDK
- Auto merging code or auto deploying fixes
- Draft pull requests (post-MVP, decision D-03)
- SAML SSO and SCIM (post-MVP, data model ready)
- Visual regression diffing
- Slack native app (generic webhook works with Slack incoming webhooks)
- Self hosted deployment
- Billing and payments
- Multi region probes

## 7. User stories and acceptance criteria

Format: As a [user], I want [action], so that [benefit].

### US-01 Sign up and sign in
As an engineer, I want to create an account and sign in, so that my work is private.
- Sign up with email and password or GitHub OAuth.
- Email must be verified before creating an organization.
- Password minimum 12 characters; common passwords rejected.
- Wrong credentials show one generic message that does not reveal whether the email exists.
- Sessions expire after 14 days of inactivity or 30 days absolute. Sign out invalidates the session on the server.
- Login attempts are rate limited per IP and per account.
- Password reset (`forgot-password` and `reset-password`) returns a generic response whether or not the email exists, is rate limited, uses a single-use token expiring in 1 hour, and invalidates all existing sessions after reset.

### US-02 Create organization
As a verified user, I want to create an organization, so that I can group sites and teammates.
- Name required, 2 to 80 characters. Slug generated, unique.
- Creator becomes `owner`.

### US-03 Add a site
As an admin, I want to add a website by URL, so that it can be monitored.
- Only `https` URLs accepted. Blank, malformed, IP address, `localhost` and private network hosts rejected.
- Site is created as `pending_verification`.
- Same hostname cannot be added twice in one organization.

### US-04 Verify domain ownership
As an admin, I want to prove I own the site, so that scans are authorized.
- Two methods: DNS TXT record or a file at a well known path.
- The system shows exact record or file content to publish.
- Verification token expires after 7 days; can be regenerated.
- No crawl, run or AI generation can start for a site that is not `verified`. Enforced in the server and in the worker.

### US-05 Create journeys with AI and review them
As an engineer, I want the agent to propose journeys and let me edit them, so that I do not write scripts.
- Admin or member can request "Generate journeys" for a verified site. Optionally add a plain language goal ("customer can add an item to cart and reach payment").
- The agent crawls within the verified hostname only, respects `robots.txt` by default, stops at configured page and time limits.
- Each proposal shows named steps in plain language (`goto`, `click`, `fill`, `assert_text`, `assert_url`, `wait_for`). Nothing runs until a human approves the version.
- User can edit, reorder, delete steps and save a new version. Versions are immutable once approved.
- Test credentials for login journeys are stored encrypted, never shown again after saving, never sent to the AI.

### US-06 Run on demand
As an engineer, I want to run a journey now, so that I can check a deployment.
- "Run now" creates a `queued` run, visible immediately.
- Status moves through `queued`, `running`, then `passed`, `failed` or `errored`.
- A run has a hard time limit (default 5 minutes, assumption).
- Duplicate click within 5 seconds does not create a second run.

### US-07 Schedule runs
As an engineer, I want journeys to run automatically, so that problems are found without me.
- Interval options: 5, 15, 30, 60 minutes, and daily. Minimum interval is a plan limit (assumption).
- Paused sites and archived journeys never run.
- If a previous run for the same journey is still running, the next one is skipped and recorded.

### US-08 Detect problems
As an engineer, I want errors captured during runs, so that I see what users would see.
- Captured per step: uncaught JavaScript exceptions, `console.error`, failed requests (network error), HTTP 4xx and 5xx on first party requests, assertion failures.
- Third party domains are recorded but do not create findings unless the owner adds them to an allow list (reduces noise).
- Each capture stores a redacted payload (see TRD security).

### US-09 View a run
As an engineer, I want to open a run and see what happened, so that I can reproduce the problem.
- Step timeline with status and duration.
- Screenshot on failure and at the end of each step (configurable).
- Trace and HAR download for `member` and above. Links are short lived and permission checked.
- Artifacts are deleted after the retention period (default 30 days, assumption).

### US-10 Findings
As an engineer, I want repeated errors grouped, so that I can act on problems, not noise.
- Findings are deduplicated by fingerprint (category, normalized message, normalized URL pattern, journey step).
- Shows first seen, last seen, occurrence count, affected journeys.
- Status can be set to `acknowledged`, `resolved`, `ignored`. A resolved finding that appears again reopens as `open` and is marked "regressed".
- A finding auto-resolves after 3 consecutive passing runs of the journey that produced it (assumption).
- Filters: site, severity, status, category, date range.

### US-11 AI analysis
As an engineer, I want a plain language explanation, so that I know where to look first.
- Analysis shows summary, probable cause, confidence, suggested actions, and which evidence it used.
- The analysis states clearly that it is a suggestion. Confidence is shown as low, medium or high.
- AI input is redacted (cookies, tokens, emails, credentials, personal data patterns removed).
- If the AI service fails, the finding is still shown and the UI shows "Analysis unavailable" with a retry action.

### US-12 Create GitHub issue
As an engineer, I want to open a GitHub issue from a finding, so that the right team can fix it.
- Admin connects GitHub (OAuth app or GitHub App) and selects repositories (least privilege: issues write only).
- Issue includes title, severity, summary, steps to reproduce, evidence links, AI suggested fix text labeled as suggestion.
- One finding links to one issue; second click shows the existing link.
- Nothing is posted to GitHub without a user clicking the button.

### US-13 Alerts
As an on-call engineer, I want to be notified, so that I act quickly.
- Rule: site (or all), minimum severity, channel (email or webhook), target.
- One alert when a finding opens, one when it resolves or regresses. No repeat alerts for the same open finding unless severity increases.
- Webhook requests are signed (HMAC) so receivers can verify.
- Failed deliveries are retried with backoff and visible in the UI.

### US-14 Team and roles
As an owner, I want to invite teammates with roles, so that access is controlled.
- Roles and permissions follow BACKEND_SCHEMA.md matrix.
- Invitations expire in 7 days; token stored hashed.
- Last owner cannot be removed or demoted.

### US-15 Audit log
As an admin, I want a record of sensitive actions, so that I can review who did what.
- Logged: sign in, site added, verified, paused, journey approved, credential changed, integration connected, member role changed, data deletion.
- Append only. Visible to `owner` and `admin`.

### US-16 Delete data
As an owner, I want to delete a site or the organization, so that data is removed.
- Delete site removes journeys, runs, findings, artifacts for that site.
- Delete organization requires typing the organization name. Hard deletion completes within 30 days (assumption) and artifacts are removed from storage.

### US-17 Public pages
As a visitor, I want to read what the product does and its legal terms, so that I can decide whether to trust it.
- Marketing home, product, security, pricing placeholder (only if real pricing exists), contact, privacy policy, terms and conditions.
- See UI_UX_BRIEF.md for banned patterns and execution.md for the launch gate.

## 8. Non functional requirements

- **Security first:** tenant isolation, SSRF protection, encrypted secrets, redaction before AI (see TRD).
- **Availability target:** 99.5 percent for the dashboard in MVP (a target to be measured, not a promise to customers).
- **Browser support:** latest two versions of Chrome, Edge, Firefox, Safari for the dashboard.
- **Accessibility:** dashboard meets WCAG 2.2 AA for core flows.
- **Performance:** dashboard pages interactive in under 3 seconds on a normal broadband connection (design target).
- **Data retention:** defaults in section 7 are assumptions, configurable later.
- **Compliance:** privacy policy and terms are required before launch. Legal text must be reviewed by a qualified lawyer. Do not claim certifications (SOC 2, ISO 27001) that do not exist.

## 9. Constraints

- Solo or very small team; the plan favors the simplest reliable architecture.
- Browser workers are the main cost driver; limit concurrency per organization.
- Must run on a single cloud region initially.

## 10. Assumptions (not confirmed)

- A-1: Enterprise buyers will accept email and password plus GitHub login for the first customers.
- A-2: Journeys are mostly public pages or login protected pages that can use a test account. Sites behind VPN are out of scope.
- A-3: Default thresholds and retention periods listed above are acceptable.
- A-4: Customers can publish a DNS record or file to verify domains.
- A-5: Sites allow our crawler user agent. We publish the user agent string and source IP list in the documentation.
- A-6: Initial target segment is e-commerce. The demo target site models a small store (login, search, cart, checkout) with switchable seeded faults.
- A-7: Auto-resolving a finding after 3 consecutive passing runs of the originating journey is an assumption to revisit after launch feedback.

## 11. Risks

| ID | Risk | Mitigation |
|---|---|---|
| R-1 | Scanning sites without permission | Mandatory domain verification, rate limits, robots.txt, published user agent |
| R-2 | AI invents wrong causes | Show evidence, show confidence, label as suggestion, never auto apply changes |
| R-3 | Prompt injection through page content | Page content is untrusted data, AI has no write tools, outputs validated against a schema |
| R-4 | Noisy alerts cause churn | Deduplication, severity thresholds, third party allow list |
| R-5 | Journey flakiness | Retry once before marking failed, record both attempts, show flaky label |
| R-6 | Leaking customer secrets to AI or logs | Redaction layer, no credentials in prompts, log scrubbing tests |

## 12. Open questions

See README.md section "Open questions for you".

## 13. Definition of done for MVP

Every acceptance criterion in section 7 has a passing automated test or a documented manual test result, the launch gate in execution.md is complete, and the two account isolation test passes.
