# AI Evaluation Log

Prompt version: `triage-v1` (finding triager), `generate-v1` (journey generator).

## Automated checks run

- Prompt injection fixture test (`packages/agent/src/agent.test.ts`): confirmed `<untrusted_evidence>` delimiter is sent, invalid/injected JSON output (`{"delete_all":true}`) is discarded by Zod validation, retried once, and never triggers write actions.
- Off-site URL rejection test (`packages/agent/src/agent.test.ts`): confirmed AI-generated `goto` steps pointing off the verified hostname are rejected.
- Redaction leakage test (`packages/agent/src/agent.test.ts`): confirmed Authorization, Cookie, API key tokens, emails, phone numbers, long digits, and query values are stripped and only counts are recorded in `redaction_report`.
- Evidence bound test (`packages/agent/src/agent.test.ts`): confirmed `errorMessage` <= 1200 chars and `domExcerpt` <= 800 chars after redaction.

## Pending human / live-provider evaluation

- Run seeded e-commerce faults from `fixtures/demo-site` (`broken_button`, `api_500`, `js_exception`, `missing_text`) against the live Anthropic model configured via `LLM_MODEL` once `ANTHROPIC_API_KEY` is provided.
- Record precision and manually review prompt output before launch.
