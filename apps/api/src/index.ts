import { parseEnv } from '@product-name/config';
import { createDbPool } from '@product-name/db';
import { createApp } from './app.js';
import { MemoryEmailSender } from './email.js';
import { createLogger } from './logger.js';

function main(): void {
  const env = parseEnv();
  const logger = createLogger();
  const pool = createDbPool({
    connectionString: env.DATABASE_URL,
    applicationName: 'api',
  });
  const app = createApp({
    pool,
    emailSender: new MemoryEmailSender(),
    dashboardOrigin: env.DASHBOARD_ORIGIN,
    isSecureEnv: env.NODE_ENV === 'production' || env.NODE_ENV === 'staging',
    logger,
  });

  const server = app.listen(env.API_PORT, '127.0.0.1', () => {
    logger.info({ port: env.API_PORT }, 'API server listening');
  });

  const shutdown = (): void => {
    server.close(() => {
      pool
        .end()
        .then(() => {
          process.exit(0);
        })
        .catch(() => {
          process.exit(1);
        });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
