# AI Evaluation Log

Status: **NOT VERIFIED** (no live LLM provider evaluation has been run yet).

Prompt versions: `triage-v1` (finding triager), `generate-v1` (journey generator).

## Plumbing tests run with mocks only (NOT a live AI evaluation)

These unit tests in `packages/agent/src/agent.test.ts` used a mock `LlmProvider`, not the Anthropic API:

- Untrusted data delimiter check (`<untrusted_evidence>` sent; mock returned `{"delete_all":true}` which Zod rejected; retried once).
- Off-site URL rejection check (mock returned `https://attacker.example.test/`; validator threw).
- Redaction regex check (synthetic strings with Authorization, Cookie, API key, email, phone, long digits, query values stripped; counts only returned).
- Post-redaction length bounds check (`errorMessage` <= 1200 chars, `domExcerpt` <= 800 chars).

## NOT VERIFIED (required before Phase 6 exit)

- Live Anthropic API call using real `ANTHROPIC_API_KEY` and `LLM_MODEL`.
- Evaluation of seeded e-commerce faults from `fixtures/demo-site` (`broken_button`, `api_500`, `js_exception`, `missing_text`, `prompt_injection`) against the real model.
- Manual review of accuracy, precision, tone, and hallucination resistance.
- Per-organization daily token budget enforcement under real token usage.
