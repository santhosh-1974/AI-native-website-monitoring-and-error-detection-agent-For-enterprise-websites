import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { defaultDnsResolver, isBlockedIp, type DnsResolver } from '@product-name/security';
import type { JourneyStep } from '@product-name/shared';
import type { JourneyExecutionDriver, RawStepEvent, StepExecutionResult } from './executor.js';

export interface PlaywrightRunArtifacts {
  traceZip?: Buffer | undefined;
  harJson?: Buffer | undefined;
}

export interface PlaywrightDriverOptions {
  /**
   * Blocks every request whose hostname resolves to private, loopback,
   * link-local, or cloud metadata IPs (defense in depth alongside Docker
   * network egress rules). Set allowLoopbackForFixture only in isolated E2E
   * tests pointing at fixtures/demo-site on 127.0.0.1.
   */
  resolver?: DnsResolver | undefined;
  allowLoopbackForFixture?: boolean | undefined;
  allowedFixtureOrigin?: string | undefined;
  hasCredentialSteps?: boolean | undefined;
  stepTimeoutMs?: number | undefined;
  captureArtifacts?: boolean | undefined;
  secretSentinels?: ReadonlyArray<string> | undefined;
}

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
]);

/**
 * Strips postData, cookies, auth headers, and any known secret sentinel values
 * from a Playwright HAR JSON buffer before persistence or download.
 */
export function sanitizeHarJson(raw: string, secrets: ReadonlyArray<string> = []): string {
  const parsed = JSON.parse(raw) as {
    log?: {
      entries?: Array<{
        request?: {
          headers?: Array<{ name: string; value: string }>;
          postData?: unknown;
          cookies?: unknown[];
          queryString?: Array<{ name: string; value: string }>;
        };
        response?: {
          headers?: Array<{ name: string; value: string }>;
          cookies?: unknown[];
          content?: { text?: string };
        };
      }>;
    };
  };

  for (const entry of parsed.log?.entries ?? []) {
    if (entry.request) {
      delete entry.request.postData;
      entry.request.cookies = [];
      entry.request.headers = (entry.request.headers ?? []).map((h) =>
        SENSITIVE_HEADER_NAMES.has(h.name.toLowerCase()) ? { ...h, value: '[REDACTED]' } : h,
      );
      entry.request.queryString = (entry.request.queryString ?? []).map((q) => ({
        ...q,
        value: '[REDACTED]',
      }));
    }
    if (entry.response) {
      entry.response.cookies = [];
      entry.response.headers = (entry.response.headers ?? []).map((h) =>
        SENSITIVE_HEADER_NAMES.has(h.name.toLowerCase()) ? { ...h, value: '[REDACTED]' } : h,
      );
      if (entry.response.content && 'text' in entry.response.content) {
        delete entry.response.content.text;
      }
    }
  }

  let output = JSON.stringify(parsed);
  for (const secret of secrets) {
    if (secret.length > 0) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}

function resolveTarget(
  page: Page,
  target: {
    by: 'role' | 'text' | 'test_id' | 'label' | 'css';
    value: string;
    name?: string | undefined;
  },
): Locator {
  switch (target.by) {
    case 'role':
      return target.name !== undefined
        ? page.getByRole(target.value as Parameters<Page['getByRole']>[0], { name: target.name })
        : page.getByRole(target.value as Parameters<Page['getByRole']>[0]);
    case 'text':
      return page.getByText(target.value);
    case 'test_id':
      return page.getByTestId(target.value);
    case 'label':
      return page.getByLabel(target.value);
    case 'css':
      return page.locator(target.value);
  }
}

export class PlaywrightJourneyDriver implements JourneyExecutionDriver {
  private readonly browser: Browser;
  private readonly context: BrowserContext;
  private readonly page: Page;
  private readonly tempDir: string;
  private readonly harPath: string;
  private readonly tracePath: string;
  private readonly captureArtifacts: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly secretSentinels: Set<string>;
  private readonly stepEvents: RawStepEvent[] = [];
  private disposed = false;

  private constructor(
    browser: Browser,
    context: BrowserContext,
    page: Page,
    tempDir: string,
    captureArtifacts: boolean,
    defaultTimeoutMs: number,
    initialSecrets: ReadonlyArray<string>,
  ) {
    this.browser = browser;
    this.context = context;
    this.page = page;
    this.tempDir = tempDir;
    this.harPath = join(tempDir, 'run.har');
    this.tracePath = join(tempDir, 'trace.zip');
    this.captureArtifacts = captureArtifacts;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.secretSentinels = new Set(initialSecrets.filter((s) => s.length > 0));
  }

  public static async create(
    options: PlaywrightDriverOptions = {},
  ): Promise<PlaywrightJourneyDriver> {
    const tempDir = await mkdtemp(join(tmpdir(), 'pn-run-'));
    const harPath = join(tempDir, 'run.har');
    const captureArtifacts = options.captureArtifacts ?? true;
    const hasCredentialSteps = options.hasCredentialSteps ?? false;
    const resolver = options.resolver ?? defaultDnsResolver;

    const browser = await chromium.launch({ headless: true });
    const contextOptions: Parameters<Browser['newContext']>[0] = {
      acceptDownloads: false,
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 800 },
      ...(captureArtifacts
        ? {
            recordHar: {
              path: harPath,
              content: 'omit',
              mode: 'minimal',
            },
          }
        : {}),
    };
    const context = await browser.newContext(contextOptions);

    // Intercept EVERY request (not only navigations) and block private/loopback/link-local/metadata IPs.
    // Network egress rules on the runner Docker network remain the real backstop because Chromium
    // performs its own DNS resolution.
    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      let parsed: URL;
      try {
        parsed = new URL(reqUrl);
      } catch {
        await route.abort('blockedbyclient');
        return;
      }

      if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
        await route.continue();
        return;
      }

      if (
        options.allowLoopbackForFixture === true &&
        options.allowedFixtureOrigin !== undefined &&
        parsed.origin === options.allowedFixtureOrigin
      ) {
        await route.continue();
        return;
      }

      if (parsed.protocol !== 'https:') {
        await route.abort('blockedbyclient');
        return;
      }

      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (isIP(host) !== 0) {
        if (isBlockedIp(host)) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
        return;
      }

      try {
        const records = await resolver.lookupAll(host);
        if (records.length === 0 || records.some((r) => isBlockedIp(r.address))) {
          await route.abort('blockedbyclient');
          return;
        }
      } catch {
        await route.abort('blockedbyclient');
        return;
      }

      await route.continue();
    });

    if (captureArtifacts && !hasCredentialSteps) {
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    } else if (captureArtifacts) {
      // Avoid DOM snapshots on runs that fill credentials so typed values cannot appear in traces.
      await context.tracing.start({ screenshots: false, snapshots: false, sources: false });
    }

    const page = await context.newPage();
    page.setDefaultTimeout(options.stepTimeoutMs ?? 10_000);

    const driver = new PlaywrightJourneyDriver(
      browser,
      context,
      page,
      tempDir,
      captureArtifacts,
      options.stepTimeoutMs ?? 10_000,
      options.secretSentinels ?? [],
    );

    page.on('pageerror', (err) => {
      driver.stepEvents.push({
        type: 'js_exception',
        message: driver.scrubSecrets(err.message),
        url: page.url(),
        ...(err.stack ? { stackTrace: driver.scrubSecrets(err.stack) } : {}),
      });
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        driver.stepEvents.push({
          type: 'console_error',
          message: driver.scrubSecrets(msg.text()),
          url: page.url(),
        });
      }
    });

    page.on('requestfailed', (req) => {
      const failure = req.failure();
      driver.stepEvents.push({
        type: 'network_failure',
        message: driver.scrubSecrets(failure?.errorText ?? 'Network request failed'),
        url: req.url(),
      });
    });

    page.on('response', (res) => {
      if (res.status() >= 400) {
        driver.stepEvents.push({
          type: 'http_error',
          message: `HTTP ${String(res.status())} on ${res.request().method()}`,
          url: res.url(),
          status: res.status(),
        });
      }
    });

    return driver;
  }

  private scrubSecrets(input: string): string {
    let out = input;
    for (const secret of this.secretSentinels) {
      if (secret.length > 0) {
        out = out.split(secret).join('[REDACTED]');
      }
    }
    return out;
  }

  public async executeStep(
    step: JourneyStep,
    stepIndex: number,
    resolvedSecretValue: string | undefined,
  ): Promise<StepExecutionResult> {
    if (resolvedSecretValue !== undefined && resolvedSecretValue.length > 0) {
      this.secretSentinels.add(resolvedSecretValue);
    }
    const start = Date.now();
    this.stepEvents.length = 0;
    const timeout = step.timeoutMs ?? this.defaultTimeoutMs;
    let status: 'passed' | 'failed' = 'passed';
    let errorMessage: string | undefined;

    try {
      switch (step.action) {
        case 'goto':
          await this.page.goto(step.url, { waitUntil: 'load', timeout });
          break;
        case 'click': {
          const locator = resolveTarget(this.page, step.target);
          await locator.click({ timeout });
          break;
        }
        case 'fill': {
          const valueToFill = resolvedSecretValue ?? step.value ?? '';
          const locator = resolveTarget(this.page, step.target);
          await locator.fill(valueToFill, { timeout });
          break;
        }
        case 'assert_text': {
          const locator = step.target
            ? resolveTarget(this.page, step.target)
            : this.page.getByText(step.text);
          await locator.first().waitFor({ state: 'visible', timeout });
          const actual = (await locator.first().textContent({ timeout })) ?? '';
          if (!actual.includes(step.text)) {
            throw new Error(`Expected text "${step.text}" not visible`);
          }
          break;
        }
        case 'assert_url': {
          await this.page.waitForURL((url) => url.toString().includes(step.pattern), { timeout });
          break;
        }
        case 'wait_for': {
          if (step.target) {
            await resolveTarget(this.page, step.target)
              .first()
              .waitFor({ state: 'visible', timeout });
          } else {
            await this.page.waitForTimeout(Math.min(timeout, 5_000));
          }
          break;
        }
      }
    } catch (err) {
      status = 'failed';
      errorMessage = this.scrubSecrets(err instanceof Error ? err.message : 'Step failed');
      this.stepEvents.push({
        type: 'assertion_failure',
        message: errorMessage,
        url: this.page.url(),
      });
    }

    let screenshotPng: Buffer | undefined;
    try {
      if (!(step.action === 'fill' && step.credentialRef !== undefined)) {
        screenshotPng = await this.page.screenshot({ type: 'png', fullPage: false });
      }
    } catch {
      screenshotPng = undefined;
    }

    return {
      stepIndex,
      action: step.action,
      description: step.description,
      status,
      durationMs: Date.now() - start,
      events: [...this.stepEvents],
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(screenshotPng !== undefined ? { screenshotPng } : {}),
    };
  }

  public async finalizeArtifacts(): Promise<PlaywrightRunArtifacts> {
    if (this.disposed || !this.captureArtifacts) {
      return {};
    }
    const result: PlaywrightRunArtifacts = {};
    try {
      await this.context.tracing.stop({ path: this.tracePath });
      result.traceZip = await readFile(this.tracePath);
    } catch {
      result.traceZip = undefined;
    }

    // Close context so Playwright flushes the HAR file to disk.
    await this.context.close();
    this.disposed = true;
    try {
      const rawHar = await readFile(this.harPath, 'utf8');
      const sanitized = sanitizeHarJson(rawHar, [...this.secretSentinels]);
      await writeFile(this.harPath, sanitized, 'utf8');
      result.harJson = Buffer.from(sanitized, 'utf8');
    } catch {
      result.harJson = undefined;
    }
    return result;
  }

  public async dispose(): Promise<void> {
    try {
      if (!this.disposed) {
        await this.context.close();
        this.disposed = true;
      }
    } finally {
      await this.browser.close();
      await rm(this.tempDir, { recursive: true, force: true });
    }
  }
}
