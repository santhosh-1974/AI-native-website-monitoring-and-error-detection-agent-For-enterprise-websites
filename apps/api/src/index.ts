import { AnthropicProvider } from '@product-name/agent';
import { parseEnv } from '@product-name/config';
import { createDbPool } from '@product-name/db';
import { parseMasterKey } from '@product-name/security';
import { createApp } from './app.js';
import { BullMqRunQueue } from './bullmq-queue.js';
import { createLogger } from './logger.js';
import { S3ArtifactStorage } from './s3-storage.js';
import { SmtpEmailSender } from './smtp-email.js';

/**
 * Production API entry point. Wires strictly real adapters from validated env.
 * No Memory* adapters are allowed here.
 */
async function main(): Promise<void> {
  const env = parseEnv();
  const logger = createLogger();
  const pool = createDbPool({
    connectionString: env.DATABASE_URL,
    applicationName: 'api',
  });
  const storage = new S3ArtifactStorage({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
  });
  await storage.ensureBucketExists();

  const emailSender = new SmtpEmailSender({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    from: env.EMAIL_FROM,
    user: process.env['SMTP_USER'] || undefined,
    password: process.env['SMTP_PASSWORD'] || undefined,
  });

  const runQueue = new BullMqRunQueue(env.REDIS_URL);
  await runQueue.ping();

  const llmProvider =
    env.ANTHROPIC_API_KEY && env.LLM_MODEL
      ? new AnthropicProvider(env.ANTHROPIC_API_KEY, env.LLM_MODEL)
      : undefined;

  const app = createApp({
    pool,
    emailSender,
    storage,
    runQueue,
    masterKey: parseMasterKey(env.MASTER_KEY),
    masterKeyVersion: env.MASTER_KEY_VERSION,
    dashboardOrigin: env.DASHBOARD_ORIGIN,
    isSecureEnv: env.NODE_ENV === 'production' || env.NODE_ENV === 'staging',
    crawlerUserAgent: env.CRAWLER_USER_AGENT,
    llmProvider,
    logger,
  });

  const server = app.listen(env.API_PORT, '127.0.0.1', () => {
    logger.info({ port: env.API_PORT }, 'API server listening with real adapters');
  });

  const shutdown = (): void => {
    server.close(() => {
      Promise.allSettled([runQueue.close(), pool.end()])
        .then(() => {
          storage.close();
          emailSender.close();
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

main().catch((err: unknown) => {
  process.stderr.write(`API failed to start: ${err instanceof Error ? err.message : 'unknown'}\n`);
  process.exit(1);
});
