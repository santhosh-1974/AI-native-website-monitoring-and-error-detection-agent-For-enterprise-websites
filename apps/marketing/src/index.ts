import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const outDir = join(currentDir, '..', 'public');

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0B5C8C"/><path d="M8 17h4l3-7 4 12 3-5h2" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter"/></svg>`;

const baseCss = `
:root {
  --color-bg: #F6F5F2;
  --color-surface: #FFFFFF;
  --color-border: #D9D7D0;
  --color-text: #14181F;
  --color-text-muted: #4B5563;
  --color-accent: #0B5C8C;
  --color-accent-hover: #094A71;
  --color-code-bg: #EEECE6;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: "IBM Plex Sans", system-ui, -apple-system, sans-serif;
  background: var(--color-bg);
  color: var(--color-text);
  font-size: 16px;
  line-height: 24px;
}
header, footer {
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
footer { border-bottom: 0; border-top: 1px solid var(--color-border); margin-top: 48px; }
.wrap { max-width: 1120px; margin: 0 auto; padding: 16px 24px; }
.nav { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.wordmark { font-weight: 600; font-size: 16px; color: var(--color-text); text-decoration: none; }
nav a { color: var(--color-text); text-decoration: none; margin-left: 16px; font-size: 14px; }
nav a:hover, nav a:focus { color: var(--color-accent); text-decoration: underline; }
.btn-primary {
  display: inline-block;
  background: var(--color-accent);
  color: #FFFFFF;
  text-decoration: none;
  padding: 8px 16px;
  border-radius: 4px;
  font-size: 14px;
  font-weight: 500;
}
.btn-primary:hover { background: var(--color-accent-hover); color: #FFFFFF; }
main { max-width: 720px; margin: 0 auto; padding: 48px 24px; }
h1 { font-size: 44px; line-height: 48px; margin: 0 0 16px 0; }
h2 { font-size: 20px; line-height: 28px; margin: 32px 0 12px 0; }
p { max-width: 70ch; }
.panel {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  padding: 24px;
  margin: 24px 0;
}
table { width: 100%; border-collapse: collapse; background: var(--color-surface); border: 1px solid var(--color-border); }
th, td { text-align: left; padding: 12px; border-bottom: 1px solid var(--color-border); font-size: 14px; }
th { color: var(--color-text-muted); font-size: 12px; }
code { font-family: "IBM Plex Mono", ui-monospace, monospace; background: var(--color-code-bg); padding: 2px 4px; border-radius: 4px; font-size: 13px; }
.muted { color: var(--color-text-muted); font-size: 14px; }
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
`;

/**
 * DRAFT marketing page generator. Do NOT publish until Phase 4B, live AI/GitHub,
 * and the real React dashboard are complete and real demo screenshots exist.
 * All pages include robots noindex/nofollow while in DRAFT status.
 */
function renderPage(title: string, description: string, content: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>DRAFT: ${title} | PRODUCT_NAME</title>
    <meta name="description" content="${description}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="manifest" href="/site.webmanifest" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <header>
      <div class="wrap nav">
        <a class="wordmark" href="/">PRODUCT_NAME</a>
        <nav aria-label="Marketing navigation">
          <a href="/product">Product</a>
          <a href="/security">Security</a>
          <a href="/contact">Contact</a>
          <a href="/login">Sign in</a>
          <a class="btn-primary" href="/signup">Start monitoring a site</a>
        </nav>
      </div>
    </header>
    <main><p class="muted"><strong>DRAFT:</strong> Not for publication until product features and real screenshots are verified.</p>${content}</main>
    <footer>
      <div class="wrap nav">
        <span class="muted">PRODUCT_NAME</span>
        <nav aria-label="Footer navigation">
          <a href="/privacy">Privacy policy</a>
          <a href="/terms">Terms and conditions</a>
          <a href="/contact">Contact</a>
        </nav>
      </div>
    </footer>
  </body>
</html>`;
}

export function buildMarketingSite(): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'favicon.svg'), faviconSvg);
  writeFileSync(join(outDir, 'styles.css'), baseCss);
  writeFileSync(
    join(outDir, 'site.webmanifest'),
    JSON.stringify({
      name: 'PRODUCT_NAME',
      short_name: 'PRODUCT_NAME',
      start_url: '/',
      display: 'standalone',
      background_color: '#F6F5F2',
      theme_color: '#0B5C8C',
      icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
    }),
  );
  writeFileSync(join(outDir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  writeFileSync(
    join(outDir, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>/</loc></url>\n<url><loc>/product</loc></url>\n<url><loc>/security</loc></url>\n<url><loc>/contact</loc></url>\n<url><loc>/privacy</loc></url>\n<url><loc>/terms</loc></url>\n</urlset>\n`,
  );

  const pages: Array<[string, string, string, string]> = [
    [
      'index.html',
      'Website journey monitoring',
      'PRODUCT_NAME runs browser journeys on verified websites, captures errors, explains findings, and opens GitHub issues with evidence.',
      `<h1>Find the broken checkout before your customers do.</h1>
      <p>PRODUCT_NAME runs real browser journeys on your website, records JavaScript errors and failed requests, explains each problem, and opens a GitHub issue with the evidence.</p>
      <p><a class="btn-primary" href="/signup">Start monitoring a site</a> <a href="/product">See how it works</a></p>
      <h2>How it works</h2>
      <ol>
        <li>Verify your domain with a DNS TXT record or well-known file.</li>
        <li>Review and approve user journeys proposed for your site.</li>
        <li>Run approved journeys on demand or on a schedule.</li>
        <li>Read deduplicated findings and open a GitHub issue when ready.</li>
      </ol>
      <h2>What it detects</h2>
      <table>
        <thead><tr><th>Category</th><th>Description</th></tr></thead>
        <tbody>
          <tr><td><code>js_exception</code></td><td>Uncaught JavaScript exceptions thrown during a run.</td></tr>
          <tr><td><code>console_error</code></td><td>Errors logged to the browser console.</td></tr>
          <tr><td><code>network_failure</code></td><td>Failed first-party network requests.</td></tr>
          <tr><td><code>http_error</code></td><td>HTTP 4xx and 5xx responses on first-party requests.</td></tr>
          <tr><td><code>assertion_failure</code></td><td>Expected text or URL assertions that did not match.</td></tr>
          <tr><td><code>performance</code></td><td>Page load and Largest Contentful Paint threshold breaches.</td></tr>
          <tr><td><code>accessibility</code></td><td>Automated serious violations only. Cannot prove full accessibility.</td></tr>
          <tr><td><code>broken_link</code></td><td>Broken links encountered during a journey.</td></tr>
        </tbody>
      </table>
      <h2>What it does not do</h2>
      <ul>
        <li>No load or stress testing.</li>
        <li>Does not auto-merge code or deploy fixes.</li>
        <li>Automated accessibility checks do not prove full compliance.</li>
      </ul>
      <h2>Security summary</h2>
      <p>Domain ownership is required before any scan runs. Data is isolated per organization using PostgreSQL Row Level Security. Stored credentials use AES-256-GCM envelope encryption. Evidence is redacted before AI analysis. Read the full <a href="/security">Security page</a>.</p>`,
    ],
    [
      'product.html',
      'Product',
      'How PRODUCT_NAME runs journeys, deduplicates findings, and creates GitHub issues.',
      `<h1>Product</h1>
      <p>Teams verify a site, approve immutable journey versions, run them in isolated browser contexts, and act on grouped findings.</p>
      <div class="panel"><h2>Deduplicated findings</h2><p>Repeated failures with the same fingerprint increment one finding rather than creating noisy duplicate alerts. Findings auto-resolve after 3 consecutive passing runs of the originating journey.</p></div>
      <div class="panel"><h2>AI suggestions with evidence</h2><p>Each analysis is labeled as a suggestion, includes confidence (low, medium, or high), and lists the evidence used. Nothing is modified automatically.</p></div>`,
    ],
    [
      'security.html',
      'Security',
      'Security architecture and controls for PRODUCT_NAME.',
      `<h1>Security</h1>
      <ul>
        <li><strong>Domain verification:</strong> No crawl, run, or AI generation starts unless the domain is verified via DNS TXT record or well-known file.</li>
        <li><strong>SSRF protection:</strong> Only HTTPS on verified hostnames is permitted. DNS is resolved before requests and redirects, blocking loopback, private, link-local, and cloud metadata ranges.</li>
        <li><strong>Tenant isolation:</strong> Every tenant table uses PostgreSQL Row Level Security with <code>FORCE ROW LEVEL SECURITY</code> and transaction-local organization context.</li>
        <li><strong>Encrypted secrets:</strong> Site credentials, GitHub tokens, and webhook signing secrets use AES-256-GCM envelope encryption.</li>
        <li><strong>Redaction before AI:</strong> Headers, tokens, emails, phone numbers, long digit sequences, and query string values are removed before LLM analysis.</li>
        <li><strong>Crawler identity:</strong> Requests identify themselves with <code>PRODUCT_NAME-Bot/0.1</code> and honor <code>robots.txt</code> by default.</li>
      </ul>
      <p>Security contact: replace with your real security contact email before launch.</p>`,
    ],
    [
      'contact.html',
      'Contact',
      'Contact the PRODUCT_NAME team.',
      `<h1>Contact</h1>
      <p>Replace this placeholder contact address with your real support email before launch.</p>
      <div class="panel">
        <p>Include your organization name and a short description of your question.</p>
      </div>`,
    ],
    [
      'privacy.html',
      'Privacy policy',
      'Privacy policy for PRODUCT_NAME.',
      `<h1>Privacy policy</h1>
      <p class="muted">Last updated: 2026-12-19 (draft pending review by a qualified lawyer before launch).</p>
      <h2>Data collected</h2>
      <p>We store account information (email, display name, Argon2id password hash), organization memberships, verified site metadata, run steps, error evidence, and audit logs.</p>
      <h2>AI processing disclosure</h2>
      <p>Redacted error evidence is sent to the configured LLM provider to generate triage suggestions. Full HTML pages, HAR files, and stored site credentials are not sent.</p>
      <h2>Retention and deletion</h2>
      <p>Organization owners can delete a site or request organization deletion from settings. Artifacts expire after 30 days by default.</p>`,
    ],
    [
      'terms.html',
      'Terms and conditions',
      'Terms and conditions for PRODUCT_NAME.',
      `<h1>Terms and conditions</h1>
      <p class="muted">Last updated: 2026-12-19 (draft pending review by a qualified lawyer before launch).</p>
      <h2>Authorized monitoring only</h2>
      <p>You may only add and scan domains that you own or have written authorization to test. Domain ownership verification is mandatory.</p>
      <h2>Service scope</h2>
      <p>AI analysis outputs are suggestions for human review. You remain responsible for reviewing any code or configuration changes.</p>`,
    ],
    [
      '404.html',
      'Page not found',
      'The requested page could not be found.',
      `<h1>Page not found</h1>
      <p>The page you requested does not exist. Return to the <a href="/">home page</a>.</p>`,
    ],
  ];

  for (const [filename, title, description, body] of pages) {
    writeFileSync(join(outDir, filename), renderPage(title, description, body));
  }
}

buildMarketingSite();
process.stdout.write(`Marketing static pages generated in ${outDir}\n`);
