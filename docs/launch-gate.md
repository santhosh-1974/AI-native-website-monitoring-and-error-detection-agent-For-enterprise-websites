# Phase 14 Launch Gate

Status: **NOT READY FOR PUBLIC LAUNCH** (code and automated gates built; external, legal, and production infrastructure items require human action).

## Automated / repository checks

- [x] Favicon SVG and web manifest added (`apps/marketing/public/favicon.svg`, `site.webmanifest`, `apps/dashboard`)
- [x] No "Made with AI" tag, builder badge, or watermark (`scripts/banned-pattern-scan.mjs`)
- [x] No purple gradients or any CSS gradients (`scripts/banned-pattern-scan.mjs`)
- [x] No pill-shaped buttons; max radius 6px (`scripts/banned-pattern-scan.mjs`)
- [x] No fake reviews, fake metrics, fake customer logos, or counters
- [x] Hero text states what the product does
- [x] No emoji used as icons (`scripts/banned-pattern-scan.mjs`)
- [x] No em dashes in site text or UI strings (`scripts/banned-pattern-scan.mjs`)
- [x] No scroll-triggered animation; `prefers-reduced-motion` respected
- [x] No AI-generated stock photos or illustrations
- [x] No custom cursor or `mousemove` animation
- [x] No placeholder `Lorem ipsum` / `Coming soon` copy (`scripts/banned-pattern-scan.mjs`)
- [x] Privacy policy and terms draft pages live at `/privacy` and `/terms` (linked in footer)
- [x] Two-account isolation and RLS tests pass against real PostgreSQL
- [x] Backup and restore rehearsal executed locally against isolated PostgreSQL
- [x] Secret scan and `npm audit --audit-level=high` pass (0 vulnerabilities)
- [x] Acceptance evidence recorded in `docs/acceptance.md`

## Blocked on human / external actions (must check before launch)

- [ ] Replace `PRODUCT_NAME` working name and domain (Decision `D-01`)
- [ ] Custom domain connected for marketing site, dashboard, and API; valid HTTPS; apex/www redirects
- [ ] PNG favicons (32x32, 180x180, 192, 512) and real dashboard Open Graph screenshot (1200x630)
- [ ] Privacy policy and terms reviewed by a qualified lawyer with real contact details
- [ ] Real security contact email published on `/security` and `/contact`
- [ ] Human review of all marketing copy
- [ ] Transactional email provider configured with SPF, DKIM, and DMARC
- [ ] Production hosting provisioned (VPS/Docker Compose or managed platform) with real secrets
- [ ] Live Playwright Chromium runner egress firewall test, live Anthropic eval, and real GitHub App private repo test
- [ ] Production smoke test passed and rollback verified
- [ ] Two-account isolation test re-run against production configuration
