import { createServer } from 'node:http';

const port = Number(process.env['API_PORT'] ?? 3000);
const host = '127.0.0.1';

const server = createServer((req, res) => {
  if (req.url === '/healthz' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'api' }));
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        requestId: 'placeholder',
      },
    }),
  );
});

server.listen(port, host, () => {
  process.stdout.write(`api placeholder listening on http://${host}:${String(port)}\n`);
});

function shutdown(): void {
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
