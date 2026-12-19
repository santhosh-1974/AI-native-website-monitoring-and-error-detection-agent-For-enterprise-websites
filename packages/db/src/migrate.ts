import { runner } from 'node-pg-migrate';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(currentDir, '..', 'migrations');

export interface MigrateOptions {
  databaseUrl: string;
  direction?: 'up' | 'down';
  count?: number;
  verbose?: boolean;
}

export async function runMigrations(options: MigrateOptions): Promise<void> {
  await runner({
    databaseUrl: options.databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: options.direction ?? 'up',
    count: options.count ?? Infinity,
    migrationsTable: 'pgmigrations',
    singleTransaction: false,
    checkOrder: true,
    verbose: options.verbose ?? false,
    log: (msg: string) => {
      process.stdout.write(`${msg}\n`);
    },
  });
}

async function main(): Promise<void> {
  const databaseUrl = process.env['MIGRATION_DATABASE_URL'];
  if (!databaseUrl) {
    process.stderr.write('MIGRATION_DATABASE_URL is required to run migrations.\n');
    process.exit(1);
  }
  await runMigrations({ databaseUrl, direction: 'up', verbose: true });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown migration error';
    process.stderr.write(`Migration failed: ${message}\n`);
    process.exit(1);
  });
}
