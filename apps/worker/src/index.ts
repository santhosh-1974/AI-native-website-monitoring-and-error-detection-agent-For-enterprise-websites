import { parseEnv } from '@product-name/config';
import { createDbPool } from '@product-name/db';

const role = process.env['WORKER_ROLE'] ?? 'scheduler';

/**
 * Worker entry point supporting roles: scheduler, runner, analysis, notifier.
 * Uses graceful shutdown so in-flight jobs release cleanly.
 */
function main(): void {
  const env = parseEnv();
  const pool = createDbPool({
    connectionString: env.DATABASE_URL,
    max: 4,
    applicationName: `worker-${role}`,
  });

  process.stdout.write(`worker (${role}) initialized\n`);

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    pool
      .end()
      .then(() => {
        process.stdout.write(`worker (${role}) stopped cleanly\n`);
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
