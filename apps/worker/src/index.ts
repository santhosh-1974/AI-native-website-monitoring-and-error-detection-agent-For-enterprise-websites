import { parseEnv } from '@product-name/config';
import { createDbPool } from '@product-name/db';
import { parseMasterKey } from '@product-name/security';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { startRunnerWorker, type RunnerArtifactSink } from './runner-worker.js';

const role = process.env['WORKER_ROLE'] ?? 'runner';

/**
 * Worker entry point supporting runner (BullMQ + Playwright + S3).
 * Uses graceful shutdown so in-flight jobs release cleanly.
 */
function createS3Sink(env: ReturnType<typeof parseEnv>): RunnerArtifactSink {
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
  return {
    async putObject(key: string, data: Buffer, contentType: string): Promise<void> {
      await client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: key,
          Body: data,
          ContentType: contentType,
        }),
      );
    },
  };
}

function main(): void {
  const env = parseEnv();
  const pool = createDbPool({
    connectionString: env.DATABASE_URL,
    max: 4,
    applicationName: `worker-${role}`,
  });

  if (role === 'runner') {
    const handle = startRunnerWorker(env.REDIS_URL, {
      pool,
      storage: createS3Sink(env),
      masterKey: parseMasterKey(env.MASTER_KEY),
    });
    process.stdout.write('worker (runner) consuming BullMQ runs queue\n');

    let stopping = false;
    const shutdown = (): void => {
      if (stopping) return;
      stopping = true;
      Promise.allSettled([handle.close(), pool.end()])
        .then(() => {
          process.stdout.write('worker (runner) stopped cleanly\n');
          process.exit(0);
        })
        .catch(() => {
          process.exit(1);
        });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  process.stdout.write(`worker (${role}) initialized\n`);
  const shutdown = (): void => {
    pool
      .end()
      .then(() => {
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
