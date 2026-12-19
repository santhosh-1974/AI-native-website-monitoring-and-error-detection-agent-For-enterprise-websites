import { createServer } from 'node:http';

const port = Number(process.env['DASHBOARD_PORT'] ?? 5173);
const host = '127.0.0.1';

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0B5C8C"/><path d="M8 17h4l3-7 4 12 3-5h2" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter"/></svg>`;

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PRODUCT_NAME Dashboard</title>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <style>
      :root {
        --color-bg: #F6F5F2;
        --color-surface: #FFFFFF;
        --color-border: #D9D7D0;
        --color-text: #14181F;
        --color-text-muted: #4B5563;
        --color-accent: #0B5C8C;
        --color-accent-hover: #094A71;
        --color-success: #1B6B3A;
        --color-critical: #B3261E;
        --color-high: #B84A00;
        --color-medium: #8A6100;
        --color-low: #4B5563;
        --color-code-bg: #EEECE6;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "IBM Plex Sans", system-ui, -apple-system, sans-serif;
        background: var(--color-bg);
        color: var(--color-text);
        font-size: 14px;
        line-height: 20px;
      }
      .skip-link {
        position: absolute;
        left: -9999px;
      }
      .skip-link:focus {
        left: 16px;
        top: 16px;
        background: var(--color-surface);
        border: 2px solid var(--color-accent);
        padding: 8px 12px;
      }
      .layout { display: flex; min-height: 100vh; }
      nav.sidebar {
        width: 232px;
        background: var(--color-surface);
        border-right: 1px solid var(--color-border);
        padding: 16px;
      }
      .brand { font-size: 16px; font-weight: 600; margin: 0 0 24px 0; }
      nav a {
        display: block;
        color: var(--color-text);
        text-decoration: none;
        padding: 8px;
        border-radius: 4px;
      }
      nav a:hover, nav a:focus {
        background: var(--color-code-bg);
        outline: 2px solid var(--color-accent);
        outline-offset: -2px;
      }
      main { flex: 1; padding: 32px; max-width: 1200px; }
      .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
      h1 { font-size: 28px; line-height: 36px; margin: 0; }
      .muted { color: var(--color-text-muted); margin: 4px 0 0 0; }
      .btn-primary {
        background: var(--color-accent);
        color: #FFFFFF;
        border: 1px solid var(--color-accent);
        border-radius: 4px;
        height: 36px;
        padding: 0 16px;
        font-weight: 500;
        text-decoration: none;
        display: inline-flex;
        align-items: center;
      }
      .btn-primary:hover { background: var(--color-accent-hover); }
      .panel {
        background: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: 6px;
        padding: 24px;
      }
      .badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 4px;
        font-size: 12px;
        border: 1px solid var(--color-border);
        background: var(--color-code-bg);
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; animation: none !important; }
      }
      @media (max-width: 1024px) {
        .layout { flex-direction: column; }
        nav.sidebar { width: 100%; border-right: 0; border-bottom: 1px solid var(--color-border); }
      }
    </style>
  </head>
  <body>
    <a class="skip-link" href="#main-content">Skip to main content</a>
    <div class="layout">
      <nav class="sidebar" aria-label="Primary navigation">
        <p class="brand">PRODUCT_NAME</p>
        <a href="/">Dashboard</a>
        <a href="/sites">Sites</a>
        <a href="/settings/integrations">Integrations</a>
        <a href="/settings/alerts">Alerts</a>
        <a href="/settings/team">Team</a>
        <a href="/settings/audit">Audit log</a>
        <a href="/settings/organization">Organization</a>
      </nav>
      <main id="main-content">
        <div class="header">
          <div>
            <h1>Dashboard</h1>
            <p class="muted">Monitor verified websites, user journeys, runs, and deduplicated findings.</p>
          </div>
          <a class="btn-primary" href="/onboarding/site">Add site</a>
        </div>
        <section class="panel" aria-label="Sites overview">
          <p>No sites yet. Add a site and verify that you own it to start monitoring.</p>
          <p class="muted"><span class="badge">Demo data note</span> Sign in to connect your organization. Review our <a href="/privacy">Privacy policy</a> and <a href="/terms">Terms</a>.</p>
        </section>
      </main>
    </div>
  </body>
</html>`;

const server = createServer((req, res) => {
  if (req.url === '/favicon.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    res.end(faviconSvg);
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  });
  res.end(html);
});

server.listen(port, host, () => {
  process.stdout.write(`dashboard listening on http://${host}:${String(port)}\n`);
});

function shutdown(): void {
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
