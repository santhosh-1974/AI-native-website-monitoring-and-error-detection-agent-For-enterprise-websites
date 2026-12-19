import { randomBytes } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import type { LlmProvider } from '@product-name/agent';
import type { DbPool } from '@product-name/db';
import type { DnsResolver } from '@product-name/security';
import { formatApiError } from '@product-name/shared';
import type { Logger } from 'pino';
import { createAuthRouter, type GitHubOAuthClient } from './auth.js';
import type { EmailSender } from './email.js';
import { createFindingsIntegrationsRouter, type GitHubClient } from './findings-integrations.js';
import { MemoryRunQueue, createJourneysRunsRouter, type RunQueue } from './journeys-runs.js';
import { createLogger } from './logger.js';
import {
  attachRequestId,
  errorHandler,
  loadSession,
  securityHeaders,
  strictCors,
} from './middleware.js';
import { createOrgsRouter } from './orgs.js';
import type { RateLimiter } from './rate-limit.js';
import { createSitesRouter } from './sites.js';
import { MemoryArtifactStorage, type ArtifactStorage } from './storage.js';
import type { DnsTxtResolver } from './verification.js';

export interface CreateAppDeps {
  pool: DbPool;
  emailSender: EmailSender;
  dashboardOrigin: string;
  isSecureEnv: boolean;
  masterKey?: Buffer | undefined;
  masterKeyVersion?: number | undefined;
  storage?: ArtifactStorage | undefined;
  runQueue?: RunQueue | undefined;
  llmProvider?: LlmProvider | undefined;
  githubClient?: GitHubClient | undefined;
  crawlerUserAgent?: string | undefined;
  dnsTxtResolver?: DnsTxtResolver | undefined;
  dnsResolver?: DnsResolver | undefined;
  fetchImpl?: typeof fetch | undefined;
  logger?: Logger | undefined;
  githubOAuth?: GitHubOAuthClient | undefined;
  loginLimiter?: RateLimiter | undefined;
  signupLimiter?: RateLimiter | undefined;
  resetLimiter?: RateLimiter | undefined;
  extraRouters?: ReadonlyArray<express.Router> | undefined;
}

export function createApp(deps: CreateAppDeps): Express {
  const logger = deps.logger ?? createLogger();
  const storage = deps.storage ?? new MemoryArtifactStorage();
  const runQueue = deps.runQueue ?? new MemoryRunQueue();
  const masterKey = deps.masterKey ?? randomBytes(32);
  const masterKeyVersion = deps.masterKeyVersion ?? 1;
  const app = express();

  app.disable('x-powered-by');
  app.use(attachRequestId);
  app.use(securityHeaders(deps.isSecureEnv));
  app.use(strictCors(deps.dashboardOrigin));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'api' });
  });

  app.get('/readyz', async (_req, res) => {
    try {
      await deps.pool.query('SELECT 1');
      res.status(200).json({ status: 'ready', service: 'api' });
    } catch {
      res.status(503).json({ status: 'unavailable', service: 'api' });
    }
  });

  app.use('/api/v1', loadSession(deps.pool));
  app.use(
    '/api/v1',
    createAuthRouter({
      pool: deps.pool,
      emailSender: deps.emailSender,
      dashboardOrigin: deps.dashboardOrigin,
      isSecureEnv: deps.isSecureEnv,
      githubOAuth: deps.githubOAuth,
      loginLimiter: deps.loginLimiter,
      signupLimiter: deps.signupLimiter,
      resetLimiter: deps.resetLimiter,
    }),
  );
  app.use(
    '/api/v1',
    createOrgsRouter({
      pool: deps.pool,
      emailSender: deps.emailSender,
      dashboardOrigin: deps.dashboardOrigin,
    }),
  );
  app.use(
    '/api/v1',
    createSitesRouter({
      pool: deps.pool,
      storage,
      dnsTxtResolver: deps.dnsTxtResolver,
      dnsResolver: deps.dnsResolver,
      fetchImpl: deps.fetchImpl,
    }),
  );
  app.use(
    '/api/v1',
    createJourneysRunsRouter({
      pool: deps.pool,
      storage,
      runQueue,
      masterKey,
      masterKeyVersion,
      llmProvider: deps.llmProvider,
      crawlerUserAgent: deps.crawlerUserAgent,
      dnsResolver: deps.dnsResolver,
      fetchImpl: deps.fetchImpl,
    }),
  );
  app.use(
    '/api/v1',
    createFindingsIntegrationsRouter({
      pool: deps.pool,
      masterKey,
      masterKeyVersion,
      dashboardOrigin: deps.dashboardOrigin,
      llmProvider: deps.llmProvider,
      githubClient: deps.githubClient,
      dnsResolver: deps.dnsResolver,
    }),
  );

  for (const router of deps.extraRouters ?? []) {
    app.use('/api/v1', router);
  }

  app.use((req, res) => {
    res.status(404).json(formatApiError('NOT_FOUND', 'Route not found', req.ctx.requestId));
  });

  app.use(errorHandler(logger));
  return app;
}
