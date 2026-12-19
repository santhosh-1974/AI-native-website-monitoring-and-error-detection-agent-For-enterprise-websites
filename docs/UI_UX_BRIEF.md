# UI/UX Design Brief: PRODUCT_NAME

Version 0.1. Based on PRD.md and APP_FLOW.md. This file is also the website design rulebook (marketing site and dashboard).

## 1. Hard rules (non negotiable)

These apply to the marketing site and the dashboard. If a request conflicts with them, stop and ask.

### Never use

1. Purple or violet gradients. In fact, no gradients on backgrounds, buttons or text at all.
2. Pill shaped (fully rounded) buttons or tags. Maximum corner radius is 6px.
3. Fake reviews, fake testimonials, fake customer logos, fake awards.
4. Fake metrics, fake uptime numbers, fake "trusted by N companies", fake live counters, fake customer counters.
5. Vague hero text such as "Supercharge your workflow", "The future of monitoring", "Reimagine quality". Hero text must say what the product does.
6. Emoji used as icons. Use one consistent SVG icon set (Lucide, outline, 1.5px stroke).
7. Em dashes in any text (copy, UI labels, docs, comments in user visible strings). Use a period, comma, colon or hyphen.
8. Over the top scroll animation: parallax, scroll jacking, text that animates in on every section, scroll triggered counters.
9. AI generated stock imagery or AI generated illustrations or people photos. Use real product screenshots, real diagrams and plain typography only.
10. AI sounding copy: filler words ("seamless", "robust", "cutting edge", "leverage", "unlock", "elevate", "empower", "delve"), triplets of adjectives, hype, exclamation marks. Write plain sentences an engineer would write.
11. Custom cursor, cursor trails, cursor following effects.
12. Floating blobs, glassmorphism cards, neon glow, decorative grids with no meaning.
13. "Made with AI" or any builder badge or watermark.
14. Placeholder text ("Lorem ipsum", "Coming soon" sections, "Your text here") on any launched page.

### Always do

- Every claim on the site is true and verifiable today. If a feature is not shipped, it is not on the site.
- Show the real product. Screenshots are taken from the real dashboard with realistic but clearly synthetic data from our demo target site. Label demo data as "Demo data".
- Provide a favicon set, custom domain, privacy policy page and terms page before launch (see launch gate in execution.md).
- Copy is reviewed by a human before publishing.

## 2. Audience and context

- Audience: web platform engineers, QA leads, SREs, engineering managers at enterprises.
- Device: desktop first (1280px and wider), must work on tablet and phone for reading findings and acknowledging alerts.
- Environment: often used during an incident, so clarity and speed matter more than decoration.
- Experience: technical users who dislike marketing fluff.

## 3. Design personality

Words: **precise, calm, dense, honest, technical.**

References (what to learn, not copy):
- GitHub: clear information hierarchy, plain language, restrained color.
- Linear: speed and keyboard friendliness, consistent spacing.
- Sentry issue pages: how evidence, stack and metadata are laid out.

Reasons: engineers trust interfaces that look like tools, not ads.

## 4. Design foundations

### 4.1 Color tokens (light theme only in MVP)

| Token | Value | Use |
|---|---|---|
| `--color-bg` | `#F6F5F2` | Page background |
| `--color-surface` | `#FFFFFF` | Cards, tables, panels |
| `--color-border` | `#D9D7D0` | Dividers, input borders |
| `--color-text` | `#14181F` | Body text (contrast against bg above 15:1) |
| `--color-text-muted` | `#4B5563` | Secondary text (still at least 4.5:1) |
| `--color-accent` | `#0B5C8C` | Primary buttons, links, focus ring |
| `--color-accent-hover` | `#094A71` | Hover |
| `--color-success` | `#1B6B3A` | Passed, resolved |
| `--color-critical` | `#B3261E` | Critical severity, destructive actions |
| `--color-high` | `#B84A00` | High severity |
| `--color-medium` | `#8A6100` | Medium severity |
| `--color-low` | `#4B5563` | Low severity |
| `--color-code-bg` | `#EEECE6` | Code blocks |

Rules: one accent color only. Status is never communicated by color alone (always text label plus icon). Verify every text and background pair meets WCAG AA before use. No dark theme in MVP (decision, revisit later).

### 4.2 Typography

- Headings and body: **IBM Plex Sans** (400, 500, 600). Self host the font files (no third party font requests, better privacy).
- Code, IDs, URLs, stack traces: **IBM Plex Mono** (400).
- Scale (px / line height): 12/16 caption, 14/20 UI default, 16/24 body, 20/28 section title, 28/36 page title, 44/48 marketing hero only.
- Maximum text line length 70 characters.
- Sentence case everywhere. No all caps except tiny status labels.

### 4.3 Spacing and layout

- 4px base grid. Allowed steps: 4, 8, 12, 16, 24, 32, 48, 64.
- Dashboard: left sidebar 232px, content max width 1200px, tables use full width of content.
- Marketing: single column of readable width (max 720px for text), wide blocks max 1120px.

### 4.4 Surfaces and shape

- Radius: 4px for inputs and buttons, 6px for cards and panels. No pills.
- Borders 1px solid `--color-border`. Shadows: none, except a single subtle shadow on dropdowns and dialogs.
- No gradients, no glass effects.

### 4.5 Icons

Lucide icons, 16px in tables and buttons, 20px in navigation. Icons always paired with a text label except for universally understood controls (close, copy) which also have accessible names.

### 4.6 Motion

- Allowed: 120 to 160ms opacity and position transitions on dropdowns, dialogs, toasts, and row expansion.
- Not allowed: anything triggered by scroll position, anything looping, cursor effects, page load choreography.
- Honor `prefers-reduced-motion`: disable all non essential transitions.

## 5. Navigation

Dashboard left sidebar:

1. Dashboard
2. Sites (list, then per site tabs: Overview, Journeys, Runs, Findings)
3. Settings (Integrations, Alerts, Team, Audit log, Organization)

Top bar: organization switcher, search for findings (post-MVP, hide until built), user menu with Sign out.

Back behavior: breadcrumbs on detail pages (Site name / Runs / Run id). Browser back always works; no history hijacking.

Marketing header: logo (text wordmark), Product, Security, Contact, Sign in, one primary button. Footer: Privacy, Terms, Contact, GitHub (only if a real public repository exists).

## 6. Marketing site specification

Pages: Home, Product, Security, Contact, Privacy policy, Terms and conditions, 404.

### 6.1 Home (S-01)

Order of sections:

1. **Hero.** Headline states function. Proposed (editable, but must stay specific):
   - Headline: `Find the broken checkout before your customers do.`
   - Subline: `PRODUCT_NAME runs real browser journeys on your website, records JavaScript errors and failed requests, explains each problem, and opens a GitHub issue with the evidence.`
   - Primary button: `Start monitoring a site` (links to sign up). Secondary text link: `See how it works`.
   - Visual: a real screenshot of the finding detail screen (demo data) in a plain bordered frame. No device mockups, no floating elements.
2. **How it works.** Four numbered steps matching the product: verify your domain, review the journeys the agent proposes, run on a schedule, read findings and open issues. Each step has one sentence and one real screenshot crop.
3. **What it detects.** A plain table of categories from the glossary with one line each.
4. **What it does not do.** Honest list (no load testing, does not auto merge fixes, automated accessibility checks are partial).
5. **Security summary.** Domain ownership verification, tenant isolation, encrypted credentials, redaction before AI. Only statements that are implemented. Link to Security page.
6. **Final call to action.** One sentence and one button.

Banned on this page: logo wall, testimonials, counters, "trusted by", pricing table with invented tiers.

### 6.2 Product page

Longer explanation with annotated real screenshots of Run detail, Finding detail, GitHub issue created.

### 6.3 Security page

Describe real controls with the same wording as TRD section 7. No certification claims unless obtained. State how to report a vulnerability (security contact email) and the published crawler user agent.

### 6.4 Contact

Email address and a simple form (name, work email, message). Server side validation and spam protection that does not use invasive trackers.

### 6.5 Privacy policy and Terms

- Dedicated pages at `/privacy` and `/terms`, linked from footer and from sign up form.
- Content must be written for the real product behavior (what data is collected: account data, site content captured during runs, error data, AI processing disclosure, subprocessors list, retention periods, deletion process, contact for requests).
- Have a qualified lawyer review before launch. Show "Last updated" with a real date. Do not copy a template that mentions features we do not have.

### 6.6 Cookie and analytics

Prefer no analytics cookies. If privacy friendly analytics are added, disclose them in the privacy policy. Only strictly necessary cookies (session) on the dashboard. No cookie banner needed if no non essential cookies are set (confirm with legal review).

## 7. Dashboard screen specifications

General: page title (28/36), one line description, primary action top right, content below. Tables left aligned, numbers right aligned, monospace for IDs. Rows are links with visible focus.

### S-12 Dashboard
- Purpose: show which sites need attention.
- Content: list of sites with status (healthy, has open findings, pending verification, paused), open finding counts by severity, last run time and result.
- Primary action: `Add site`.
- Empty state: `No sites yet. Add a site and verify that you own it to start monitoring.` Button: `Add site`.
- No charts in MVP unless they show real data and answer a question (for example open findings over time on the site page).

### S-11 Verify domain
- Content: two method tabs (DNS record, file). Shows exact record name, type, value in monospace with Copy buttons. Status line with last checked time.
- Primary: `Check now`. Secondary: `Generate new record`.
- Errors: "We did not find the record yet. DNS changes can take time to appear." Never claim a fixed duration.

### S-15 Journey generation
- Content: progress list (crawl, analyze, propose) with real counts, then proposals as cards: name, plain language steps, pages touched.
- Actions per proposal: `Review and edit`, `Discard`.
- Clear note: "Nothing runs until you approve a version."

### S-16 Journey editor
- Left: ordered step list (action, target, expected result) with inline edit, drag handle and keyboard reorder.
- Right: version history, schedule control, credentials (write only field, shows "Saved" status only), `Save as new version`, `Approve version` (admin).
- Validation shown inline per step. Unsaved changes prompt on leave.

### S-18 Run detail
- Header: journey, trigger, status badge, duration, started at.
- Step timeline: status icon plus text, duration, expandable detail (error text, request, screenshot).
- Side panel: findings detected in this run (link), artifacts (screenshot, trace, HAR) with download buttons for member and above.
- Failed step is expanded by default.

### S-19 Findings list
- Columns: severity, title, category, site or journey, status, occurrences, last seen.
- Filters: status (default `open`), severity, category, date. Filter state in URL.
- Empty state: `No findings match these filters.` with `Clear filters`.

### S-20 Finding detail
Order of content (top to bottom):
1. Title, severity badge, status control, "regressed" label if applicable.
2. Summary line: first seen, last seen, occurrences, affected journeys.
3. **Evidence:** failing step, screenshot, error message, stack, failed request metadata. Monospace blocks with Copy.
4. **AI analysis:** summary, probable cause, confidence, suggested actions, optional suggested patch in a code block. Label above: `AI suggestion. Review before acting.` Evidence used is listed.
5. **GitHub:** `Create GitHub issue` button or linked issue.
6. Occurrence history table.

Never present AI output as a fact. Never auto expand the patch if confidence is low.

### S-21 Integrations, S-22 Alerts, S-23 Team, S-24 Audit, S-25 Organization
- Standard settings tables and forms. Destructive actions in a clearly separated "Danger zone" section with typed confirmation.
- Webhook secret shown once at creation with explicit warning.

## 8. Component specification and states

| Component | Specification |
|---|---|
| Button primary | Accent background, white text, 4px radius, 36px height (44px touch target on mobile). States: default, hover, focus (2px outline accent with 2px offset), disabled (muted), loading (label stays, spinner on left, disabled) |
| Button secondary | White background, border, text color. Same states |
| Button destructive | Critical color, used only after confirmation dialog for irreversible actions |
| Input | 36px height, label above, helper text below, error text with icon below, error border critical |
| Select, checkbox, radio | Native elements styled minimally for accessibility |
| Table | Header row 12/16 muted text, row height 44px, hover background tint, sticky header on long lists |
| Badge | 4px radius, text label always present, never only color |
| Toast | Bottom left, 5 seconds, dismissible, errors persist until dismissed |
| Dialog | Focus trapped, Escape closes, first field focused, returns focus on close |
| Skeleton | Same layout as loaded content, no shimmer animation beyond a static muted block |
| Code block | Mono 13px, code background, horizontal scroll, Copy button |

## 9. Responsive rules

- At 1024px and below the sidebar collapses to a top menu button.
- Tables become stacked rows with the key fields (severity, title, status) first.
- Step editor switches to one column; version history moves below.
- Actions stay reachable: primary action sticky at bottom on small screens only on forms.

## 10. Accessibility

- Target WCAG 2.2 AA.
- Everything operable by keyboard; visible focus; logical tab order; skip to content link.
- Labels attached to inputs; errors announced with `aria-live="polite"`.
- Do not rely on color alone for status.
- Touch targets at least 44px on mobile.
- Respect reduced motion and browser zoom to 200 percent without loss of function.
- Screenshots in the product have alt text describing content; the marketing site images have meaningful alt text.
- Manual pass with keyboard only and one screen reader before launch.

## 11. Content rules and microcopy

- Plain sentences, active voice, present tense, no exclamation marks, no em dashes.
- Buttons are verbs: `Add site`, `Run now`, `Approve version`, `Create GitHub issue`.
- Errors say what happened and what to do: `The site returned status 503 on step 4. Check the server logs for that request.`
- Never say "Oops" or "Something went wrong" without detail. If the cause is unknown, say that and offer Retry plus a reference ID.
- Confirmations name the object: `Delete site example.com and all its runs and findings?`
- Terminology must match README.md glossary exactly (for example always "finding", never "issue" for our own concept, because "issue" means GitHub issue).

## 12. Assets checklist (for launch gate)

- Favicon: SVG, 32x32 PNG, 180x180 Apple touch icon, 192 and 512 PNG for the web manifest.
- Open Graph image: a real product screenshot with plain title text, 1200x630.
- Wordmark: plain text logo in IBM Plex Sans semi bold until a real logo exists.
- `robots.txt`, `sitemap.xml`, canonical URLs, page titles and meta descriptions written by hand for each page.
- No third party badges or "built with" marks.

## 13. Design review checklist (run before every release)

- [ ] No gradients, pills, emojis as icons, em dashes, cursor effects
- [ ] No claims, numbers or logos that are not real
- [ ] All screenshots are real and labeled demo data
- [ ] Every screen has loading, empty, error states
- [ ] Contrast and keyboard checks pass
- [ ] Terminology matches glossary
