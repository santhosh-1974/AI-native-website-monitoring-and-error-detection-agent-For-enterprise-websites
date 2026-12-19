import { createServer } from 'node:http';

const port = Number(process.env['DASHBOARD_PORT'] ?? 5173);
const host = '127.0.0.1';

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PRODUCT_NAME Dashboard</title>
  </head>
  <body>
    <main>
      <h1>PRODUCT_NAME</h1>
      <p>Dashboard placeholder running.</p>
    </main>
  </body>
</html>`;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});

server.listen(port, host, () => {
  process.stdout.write(`dashboard placeholder listening on http://${host}:${String(port)}\n`);
});

function shutdown(): void {
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
