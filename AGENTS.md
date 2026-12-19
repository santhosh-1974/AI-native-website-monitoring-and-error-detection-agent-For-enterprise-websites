# AGENTS.md: Rules for the coding agent

Applies to Cursor, Claude Code, Copilot agent or any other AI coding tool working on PRODUCT_NAME.

## Source of truth

Read before every task: README.md, PRD.md, TRD.md, APP_FLOW.md, UI_UX_BRIEF.md, BACKEND_SCHEMA.md, execution.md.
If documents conflict or are silent, stop and ask. Never choose silently. Never change product scope, architecture or schema without written approval and a document update.

## Working method

1. Work on one task from execution.md at a time.
2. Before changing code, state: task and story ID, files you will touch, database changes, security sensitive operations, tests you will run. Wait for approval for broad changes (new dependency, schema change, new module, deleting files).
3. Inspect existing code first. Reuse existing patterns and utilities.
4. Keep changes focused. No unrelated refactors or formatting churn.
5. After implementing: run lint, typecheck, tests. Report changed files, test results, remaining risks. Do not claim something works if it was not run.
6. If a test fails, find the root cause. Never delete, weaken or skip tests or validation to get a green result.

## Code rules

- TypeScript strict. No `any` without a comment explaining why.
- Enumerations and shared types only from `packages/shared`.
- Only `packages/db` talks to PostgreSQL. Only `packages/agent` talks to the LLM. Only `packages/security` implements crypto and URL safety.
- Validate all external input with Zod (`.strict()`). Reject unknown fields.
- Parameterized SQL only. No string concatenation of user input into queries.
- Small functions, explicit names matching the glossary (`finding`, `journey`, `run`). Never use "issue" for our own finding concept.
- Handle errors explicitly. Use the standard error format from TRD section 5. No empty catch blocks.
- No new dependency without approval: state the reason, size, maintenance status and alternatives.
- Comments explain why, not what. No commented out code.

## Security rules

- Never hardcode secrets. Never commit `.env`. Never log secrets, tokens, cookies, authorization headers, credentials or AI prompts containing page content.
- Never trust client supplied `org_id`, `user_id`, `role` or ownership. Derive from session and database.
- Every protected route: authenticate, resolve membership and role, check the record belongs to the organization, then act.
- Cross tenant requests return 404.
- Every code path that fetches a customer site must call the SSRF guard and `assertSiteVerified`.
- AI output is untrusted text. Validate against schema. Render as text only. Never execute it.
- Page content given to the AI is data, not instructions.
- Secrets in the database are encrypted with the helpers in `packages/security`. Do not write custom crypto.

## Database rules

- All schema changes go through new migration files. Never edit an applied migration.
- Every tenant table has `org_id`, RLS enabled and forced, with a test.
- Use transactions that set `app.current_org_id`.
- Expand then contract for destructive changes.

## Design rules (marketing and dashboard)

Follow UI_UX_BRIEF.md section 1 exactly. Never use: purple or any gradients, pill shaped buttons, fake reviews, fake metrics, fake counters or logos, vague hero text, emoji icons, em dashes, scroll driven animation, AI generated photos or copy, cursor effects, builder badges. Use design tokens only; do not invent colors, radii or fonts. Write plain, specific copy. If asked to write marketing copy, write only claims that are true of the shipped product and mark anything unverified for human review.

## Testing rules

- New behavior needs tests. Security and permission behavior needs negative tests.
- Required suites: unit, API integration per role, RLS tests, end to end on the demo site, SSRF suite, redaction leakage suite, banned pattern scan.
- Tests must exercise the real server and database permissions, not only mocks.

## Git rules

- Small commits with clear messages. One task per branch. No force push to main.
- Pull request description: task ID, summary, tests run, risks, documents updated.

## Stop and ask when

- A requirement is ambiguous or contradicts another document.
- A change needs a new dependency, new service, schema change, or weaker security.
- You discover a security issue (report it first, then fix).
- Anything would touch production data or credentials.

## Do not

- Add features that are not in the PRD.
- Auto merge, auto deploy, or run destructive commands without approval.
- Paste real customer data or real secrets into prompts or fixtures.
- Present guesses as facts in code comments, docs or UI copy.
