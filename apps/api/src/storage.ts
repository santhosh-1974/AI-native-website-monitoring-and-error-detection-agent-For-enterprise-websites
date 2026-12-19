import { createHmac } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { timingSafeEqualString } from '@product-name/security';

export interface ArtifactStorage {
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer | null>;
  deleteObject(key: string): Promise<void>;
  deleteByPrefix(prefix: string): Promise<number>;
  createSignedDownloadUrl(key: string, ttlSeconds: number): Promise<string>;
}

/**
 * Safe key sanitizer blocking path traversal before touching disk or bucket.
 */
export function assertSafeStorageKey(key: string): string {
  if (
    key.length === 0 ||
    key.length > 512 ||
    key.startsWith('/') ||
    key.includes('..') ||
    key.includes('\\') ||
    !/^[a-zA-Z0-9/_\-.]+$/.test(key)
  ) {
    throw new Error('Invalid artifact storage key');
  }
  return key;
}

export class LocalArtifactStorage implements ArtifactStorage {
  private readonly baseDir: string;
  private readonly signingSecret: string;
  private readonly publicBaseUrl: string;

  public constructor(baseDir: string, signingSecret: string, publicBaseUrl: string) {
    this.baseDir = resolve(baseDir);
    this.signingSecret = signingSecret;
    this.publicBaseUrl = publicBaseUrl.replace(/\/$/, '');
  }

  private resolveKeyPath(key: string): string {
    const safeKey = assertSafeStorageKey(key);
    const full = resolve(join(this.baseDir, safeKey));
    if (!full.startsWith(this.baseDir + sep) && full !== this.baseDir) {
      throw new Error('Storage key escapes root directory');
    }
    return full;
  }

  public async putObject(key: string, data: Buffer, _contentType: string): Promise<void> {
    const fullPath = this.resolveKeyPath(key);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, data);
  }

  public async getObject(key: string): Promise<Buffer | null> {
    const fullPath = this.resolveKeyPath(key);
    try {
      return await readFile(fullPath);
    } catch {
      return null;
    }
  }

  public async deleteObject(key: string): Promise<void> {
    const fullPath = this.resolveKeyPath(key);
    await rm(fullPath, { force: true });
  }

  public async deleteByPrefix(prefix: string): Promise<number> {
    const fullPath = this.resolveKeyPath(prefix);
    await rm(fullPath, { recursive: true, force: true });
    return 1;
  }

  public createSignedDownloadUrl(key: string, ttlSeconds: number): Promise<string> {
    const safeKey = assertSafeStorageKey(key);
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = createHmac('sha256', this.signingSecret)
      .update(`${safeKey}.${String(expires)}`, 'utf8')
      .digest('hex');
    const url = `${this.publicBaseUrl}/api/v1/artifacts/download?key=${encodeURIComponent(safeKey)}&expires=${String(expires)}&sig=${sig}`;
    return Promise.resolve(url);
  }

  public verifySignedDownload(key: string, expiresRaw: string, sig: string): boolean {
    if (!/^\d+$/.test(expiresRaw)) {
      return false;
    }
    const expires = Number(expiresRaw);
    if (expires < Math.floor(Date.now() / 1000)) {
      return false;
    }
    try {
      const safeKey = assertSafeStorageKey(key);
      const expected = createHmac('sha256', this.signingSecret)
        .update(`${safeKey}.${expiresRaw}`, 'utf8')
        .digest('hex');
      return timingSafeEqualString(expected, sig);
    } catch {
      return false;
    }
  }
}

export class MemoryArtifactStorage implements ArtifactStorage {
  private readonly store = new Map<string, { data: Buffer; contentType: string }>();
  private readonly signingSecret: string;
  private readonly publicBaseUrl: string;

  public constructor(
    signingSecret = 'test-artifact-signing-secret',
    publicBaseUrl = 'http://localhost:3000',
  ) {
    this.signingSecret = signingSecret;
    this.publicBaseUrl = publicBaseUrl.replace(/\/$/, '');
  }

  public putObject(key: string, data: Buffer, contentType: string): Promise<void> {
    const safeKey = assertSafeStorageKey(key);
    this.store.set(safeKey, { data: Buffer.from(data), contentType });
    return Promise.resolve();
  }

  public getObject(key: string): Promise<Buffer | null> {
    return Promise.resolve(this.store.get(assertSafeStorageKey(key))?.data ?? null);
  }

  public deleteObject(key: string): Promise<void> {
    this.store.delete(assertSafeStorageKey(key));
    return Promise.resolve();
  }

  public deleteByPrefix(prefix: string): Promise<number> {
    const safePrefix = assertSafeStorageKey(prefix);
    let count = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(safePrefix)) {
        this.store.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  public createSignedDownloadUrl(key: string, ttlSeconds: number): Promise<string> {
    const safeKey = assertSafeStorageKey(key);
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = createHmac('sha256', this.signingSecret)
      .update(`${safeKey}.${String(expires)}`, 'utf8')
      .digest('hex');
    return Promise.resolve(
      `${this.publicBaseUrl}/api/v1/artifacts/download?key=${encodeURIComponent(safeKey)}&expires=${String(expires)}&sig=${sig}`,
    );
  }
}
