# App Flow: PRODUCT_NAME

Version 0.1. Based on PRD.md and TRD.md. Story IDs reference PRD.md.

## 1. Core journey

A new engineer signs up, creates an organization, adds and verifies a site, approves an AI proposed journey, runs it, sees a finding, reads the AI analysis and opens a GitHub issue.

- Start state: visitor opens the marketing site.
- End state: a GitHub issue exists and the finding page shows the link (US-12).

## 2. Screen inventory

| ID | Screen | Route | Access |
|---|---|---|---|
| S-01 | Marketing home | `/` | Public |
| S-02 | Marketing: Product, Security, Contact | `/product`, `/security`, `/contact` | Public |
| S-03 | Privacy policy | `/privacy` | Public |
| S-04 | Terms and conditions | `/terms` | Public |
| S-05 | Sign up | `/signup` | Public |
| S-06 | Check your email | `/verify-sent` | Public |
| S-07 | Email verified | `/verify` | Token |
| S-08 | Sign in | `/login` | Public |
| S-09 | Create organization | `/onboarding/org` | Signed in |
| S-10 | Add site | `/onboarding/site` | admin |
| S-11 | Verify domain | `/sites/:id/verify` | admin |
| S-12 | Dashboard (all sites) | `/` in app | viewer+ |
| S-13 | Site overview | `/sites/:id` | viewer+ |
| S-14 | Journeys list | `/sites/:id/journeys` | viewer+ |
| S-15 | Journey generation (progress and proposals) | `/sites/:id/journeys/new` | member+ |
| S-16 | Journey editor and version review | `/journeys/:id` | viewer read, member edit, admin approve |
| S-17 | Runs list | `/sites/:id/runs` | viewer+ |
| S-18 | Run detail | `/runs/:id` | viewer+ |
| S-19 | Findings list | `/sites/:id/findings` | viewer+ |
| S-20 | Finding detail | `/findings/:id` | viewer read, member act |
| S-21 | Integrations | `/settings/integrations` | admin |
| S-22 | Alert rules | `/settings/alerts` | admin |
| S-23 | Team and invitations | `/settings/team` | admin |
| S-24 | Audit log | `/settings/audit` | admin |
| S-25 | Organization settings and deletion | `/settings/organization` | owner |
| S-26 | Accept invitation | `/invitations/:token` | Token |
| S-27 | Not found | any unknown | Any |
| S-28 | Access denied / session expired | modal or page | Any |
| S-29 | Forgot password | `/forgot-password` | Public |
| S-30 | Reset password | `/reset-password` | Token |

Modals: confirm delete, approve journey version, create GitHub issue, add alert rule, credential entry.

## 3. Primary flow, step by step

| Step | User action | System response | Next state | Story |
|---|---|---|---|---|
| 1 | Opens marketing home, clicks "Start free" (or the real call to action) | Navigates to sign up | S-05 | US-17 |
| 2 | Submits email and password | Validate, create unverified user, send email | S-06 | US-01 |
| 3 | Clicks link in email | Verify token, mark verified | S-07 then S-09 | US-01 |
| 4 | Enters organization name | Create org, make user owner | S-10 | US-02 |
| 5 | Enters site URL | Validate https and public host, create site `pending_verification` | S-11 | US-03 |
| 6 | Copies DNS record, publishes it, clicks Check | Server resolves TXT and compares token | Verified: S-13. Not found yet: stay with message and next check hint | US-04 |
| 7 | Clicks "Generate journeys" | Enqueue crawl and generation, show progress | S-15 | US-05 |
| 8 | Reviews proposed journey, edits a step, approves | Save new version, admin approval creates active version | S-16 | US-05 |
| 9 | Clicks "Run now" | Create queued run, redirect to run | S-18 | US-06 |
| 10 | Watches run complete | Status updates by polling every 3 seconds | Passed or failed | US-06, US-09 |
| 11 | Opens finding from failed run | Show evidence and AI analysis | S-20 | US-10, US-11 |
| 12 | Clicks "Create GitHub issue", picks repo, confirms | Create issue, store link | S-20 with link | US-12 |

## 4. Decision branches

```mermaid
flowchart TD
    A([Open app]) --> B{Signed in?}
    B -- No --> C[Sign in or Sign up]
    B -- Yes --> D{Email verified?}
    D -- No --> E[Check your email screen]
    D -- Yes --> F{Member of an organization?}
    F -- No --> G[Create organization]
    F -- Yes --> H{Any site added?}
    H -- No --> I[Add site]
    H -- Yes --> J[Dashboard]
    I --> K[Verify domain]
    K --> L{Record found?}
    L -- No --> M[Show not found yet message and retry]
    M --> K
    L -- Yes --> N[Site verified]
    N --> O[Generate journeys]
    O --> P[Review and approve]
    P --> Q[Run now or schedule]
    Q --> R{Run result}
    R -- passed --> S([Run saved, no finding])
    R -- failed --> T[Finding created or updated]
    R -- errored --> U[Show system error, offer retry]
    T --> V[AI analysis]
    V --> W[Create GitHub issue]
    W --> X([Issue linked])
```

## 5. Run lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: worker picks up
    queued --> canceled: user cancels
    running --> passed: all steps ok
    running --> failed: assertion or error found
    running --> errored: system or timeout fault
    running --> canceled: user cancels
    errored --> queued: automatic retry (max 2)
    passed --> [*]
    failed --> [*]
    errored --> [*]
    canceled --> [*]
```

## 6. Finding lifecycle

```mermaid
stateDiagram-v2
    [*] --> open: first detection
    open --> acknowledged: user acknowledges
    open --> resolved: user resolves or 3 consecutive passing runs (assumption)
    open --> ignored: user ignores
    acknowledged --> resolved
    resolved --> open: detected again (marked regressed)
    ignored --> open: user reopens
```

## 7. Alternate, empty, loading and failure paths

| Situation | Screen | Behavior |
|---|---|---|
| No sites | S-12 | Empty state: one sentence explaining what to do, one primary button "Add a site" |
| No journeys | S-14 | Empty state with "Generate journeys" and "Create manually" |
| No runs yet | S-17 | "No runs yet" with "Run now" if a journey is active |
| No findings | S-19 | Plain statement that nothing was detected in the selected period |
| Loading any list | All | Skeleton rows that match the final layout; no spinner only screens |
| Network failure | All | Inline message "Could not load data" with Retry button. Keep previous data if present |
| Session expired | Any | Redirect to sign in with message, return to the same route after login |
| Not permitted (viewer clicks admin action) | Any | Control is not shown; direct URL gives S-28 and server returns 403 |
| Another tenant's record ID in URL | Any | S-27 Not found (server returns 404, not 403) |
| Double submit | Forms | Button disabled while pending; server idempotency key |
| Verification token expired | S-11 | Offer "Generate new record" |
| Site unreachable during run | S-18 | Run marked `failed` with category `network_failure` after retry; clear message |
| Site blocks our crawler | S-15, S-18 | Show "The site blocked our requests" with allow list instructions, run marked `errored` not `failed` |
| AI analysis unavailable | S-20 | "Analysis unavailable" plus Retry. Evidence still visible |
| GitHub token revoked | S-20, S-21 | "GitHub connection needs attention" with Reconnect |
| GitHub issue already exists | S-20 | Show existing link instead of creating another |
| Webhook delivery failing | S-22 | Show last error and attempt count |
| Generation found no usable journeys | S-15 | Explain reason and offer manual creation |
| Run limit reached (plan limit) | S-16, S-17 | Show limit message, disable Run now with reason |

## 8. Access sensitive paths (must be tested)

1. User B opens `/runs/<User A run id>`: result is Not found.
2. User B calls `POST /findings/<A id>/github-issue`: result 404, no issue created.
3. Viewer calls `PATCH /findings/:id`: 403.
4. Member calls approve version: 403 (admin only).
5. Unverified site: `POST /journeys/:id/runs` returns 409 with code `SITE_NOT_VERIFIED`.
6. Artifact link requested for another tenant's artifact: 404.

## 9. Story coverage check

| Story | Screens |
|---|---|
| US-01 | S-05, S-06, S-07, S-08, S-29, S-30 |
| US-02 | S-09 |
| US-03 | S-10 |
| US-04 | S-11 |
| US-05 | S-15, S-16 |
| US-06 | S-16, S-17, S-18 |
| US-07 | S-16 (schedule control) |
| US-08 | S-18, S-20 |
| US-09 | S-18 |
| US-10 | S-19, S-20 |
| US-11 | S-20 |
| US-12 | S-20, S-21 |
| US-13 | S-22 |
| US-14 | S-23, S-26 |
| US-15 | S-24 |
| US-16 | S-13 (delete site), S-25 |
| US-17 | S-01 to S-04 |
