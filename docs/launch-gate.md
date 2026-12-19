# Phase 14 Launch Gate

Status: **NOT READY FOR PUBLIC LAUNCH.** Phases 4 through 14 are **NOT COMPLETE**. Marketing pages are marked `DRAFT` and must not be deployed publicly until real shipped product screenshots exist.

## Verified locally (not yet verified on GitHub Actions CI or PostgreSQL 16 Docker)

- [x] No "Made with AI" tag, builder badge, or watermark in current source/draft output (`scripts/banned-pattern-scan.mjs`)
- [x] No purple gradients or any CSS gradients in current source/draft output (`scripts/banned-pattern-scan.mjs`)
- [x] No pill-shaped buttons; max radius 6px in current source/draft output (`scripts/banned-pattern-scan.mjs`)
- [x] No fake reviews, fake metrics, fake customer logos, or counters in current drafts
- [x] No emoji used as icons (`scripts/banned-pattern-scan.mjs`)
- [x] No em dashes in site text or UI strings (`scripts/banned-pattern-scan.mjs`)
- [x] No scroll-triggered animation; `prefers-reduced-motion` respected
- [x] No AI-generated stock photos or illustrations
- [x] No custom cursor or `mousemove` animation
- [x] Secret scan and `npm audit --audit-level=high` pass locally (`0 vulnerabilities`)
- [x] Backup and restore rehearsal run locally against temp PostgreSQL 18.4 (`pg_dump` + restore matched row count)
- [x] Two-account isolation and RLS tests pass locally against temp PostgreSQL 18.4 (not yet verified on PG 16 Docker or production)

## NOT VERIFIED / incomplete (launch blockers)

- [ ] Phase 4B real vertical slice: Playwright runner, BullMQ/Redis queue, MinIO/S3 storage, Mailpit/SMTP, live `apps/api/src/index.ts` wiring
- [ ] Runner Docker image egress firewall blocking Postgres, Redis, RFC1918, and `169.254.169.254` (with test proof)
- [ ] Docker Compose full stack (`postgres:16.8-alpine`, `redis:7.4.2-alpine`, `mailpit`, `minio`) run live and both Dockerfiles built
- [ ] GitHub Actions CI observed passing on `main` and phase branches
- [ ] Real React + Vite dashboard SPA built and tested (all `APP_FLOW.md` screens)
- [ ] Real Astro marketing site with self-hosted IBM Plex fonts and real dashboard screenshots (labeled "Demo data")
- [ ] Live Anthropic API evaluation recorded in `docs/ai-eval.md`
- [ ] Real GitHub App HTTP client tested against a private test repository
- [ ] Replace `PRODUCT_NAME` working name and domain (Decision `D-01`)
- [ ] Custom domain connected for marketing site, dashboard, and API; valid HTTPS; apex/www redirects
- [ ] PNG favicons (32x32, 180x180, 192, 512) and real dashboard Open Graph screenshot (1200x630)
- [ ] Privacy policy and terms reviewed by a qualified lawyer with real company details, subprocessors, and real "Last updated" date
- [ ] Real security contact email published on `/security` and `/contact`
- [ ] Human review of all marketing copy (verify every claim matches shipped product)
- [ ] Transactional email provider configured with SPF, DKIM, and DMARC
- [ ] Production hosting provisioned with separate staging/prod secrets
- [ ] Production smoke test passed, rollback verified, and two-account isolation test passed in production config
- [ ] Final manual Phase 14 production audit complete
