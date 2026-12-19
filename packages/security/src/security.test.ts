import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SsrfBlockedError,
  assertSafeUrl,
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  isBlockedIp,
  safeFetch,
  signWebhookPayload,
  timingSafeEqualBuffer,
  timingSafeEqualString,
  validateSiteBaseUrl,
  verifyPassword,
  verifyWebhookSignature,
  type DnsResolver,
} from './index.js';

describe('packages/security crypto and tokens', () => {
  it('generates opaque tokens and hashes them deterministically with SHA-256', () => {
    const token = generateOpaqueToken(32);
    expect(token.length).toBeGreaterThanOrEqual(40);
    const hashA = hashToken(token);
    const hashB = hashToken(token);
    expect(hashA.byteLength).toBe(32);
    expect(timingSafeEqualBuffer(hashA, hashB)).toBe(true);
    expect(timingSafeEqualString('abc', 'abd')).toBe(false);
    expect(timingSafeEqualString('short', 'longer')).toBe(false);
  });

  it('round-trips envelope encryption and rejects tampered ciphertext or wrong master key', () => {
    const masterKey = randomBytes(32);
    const wrongKey = randomBytes(32);
    const secret = 'synthetic-site-credential-value';
    const envelope = encryptSecret(secret, masterKey, 1);

    expect(envelope.keyVersion).toBe(1);
    expect(envelope.ciphertext.toString('utf8')).not.toContain(secret);
    expect(decryptSecret(envelope, masterKey)).toBe(secret);

    const tampered = {
      ...envelope,
      ciphertext: Buffer.from(envelope.ciphertext),
    };
    tampered.ciphertext[0] = (tampered.ciphertext[0] ?? 0) ^ 0xff;
    expect(() => decryptSecret(tampered, masterKey)).toThrow();
    expect(() => decryptSecret(envelope, wrongKey)).toThrow();
    expect(() => decryptSecret({ ...envelope, keyVersion: 2 }, masterKey)).toThrow();
  });

  it('hashes and verifies passwords with Argon2id', async () => {
    const hashed = await hashPassword('CorrectHorseBatteryStaple!');
    expect(hashed.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hashed, 'CorrectHorseBatteryStaple!')).toBe(true);
    expect(await verifyPassword(hashed, 'WrongPassword123!')).toBe(false);
    expect(await verifyPassword('invalid-hash', 'anything')).toBe(false);
  });

  it('signs and verifies HMAC-SHA256 webhooks with timestamp replay guard', () => {
    const secret = 'whsec_synthetic_test';
    const body = JSON.stringify({ event: 'opened' });
    const now = 1_700_000_000;
    const sig = signWebhookPayload(secret, now, body);

    expect(verifyWebhookSignature(secret, sig, body, now)).toBe(true);
    expect(verifyWebhookSignature(secret, sig, body, now + 301)).toBe(false);
    expect(verifyWebhookSignature('wrong-secret', sig, body, now)).toBe(false);
    expect(verifyWebhookSignature(secret, sig, '{"event":"tampered"}', now)).toBe(false);
  });
});

describe('packages/security SSRF guard', () => {
  const publicDns: DnsResolver = {
    async lookupAll() {
      return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
    },
  };

  it('blocks private, loopback, metadata, link-local, and IPv6 internal addresses', () => {
    const blocked = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `${ip} must be blocked`).toBe(true);
    }
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('rejects unsafe site base URLs', () => {
    const badUrls = [
      'http://example.com',
      'https://127.0.0.1',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/',
      'https://localhost/',
      'https://sub.localhost/',
      'https://internal.local/',
      'https://user:pass@example.com',
      'https://example.com:8443',
      'https://intranet/',
      'not-a-url',
    ];
    for (const url of badUrls) {
      expect(() => validateSiteBaseUrl(url), `${url} must be rejected`).toThrow(SsrfBlockedError);
    }
    const ok = validateSiteBaseUrl('https://Shop.Example.COM:443/path');
    expect(ok.hostname).toBe('shop.example.com');
  });

  it('blocks DNS resolving to private IPs and enforces hostname allowlist', async () => {
    const privateDns: DnsResolver = {
      async lookupAll() {
        return Promise.resolve([{ address: '10.0.0.5', family: 4 }]);
      },
    };
    await expect(
      assertSafeUrl('https://evil.example.com', { resolver: privateDns }),
    ).rejects.toThrow(SsrfBlockedError);
    await expect(
      assertSafeUrl('https://other.example.com', {
        allowedHostname: 'shop.example.com',
        resolver: publicDns,
      }),
    ).rejects.toThrow(SsrfBlockedError);
    const allowed = await assertSafeUrl('https://shop.example.com/', {
      allowedHostname: 'shop.example.com',
      resolver: publicDns,
    });
    expect(allowed.resolvedAddresses).toEqual(['93.184.216.34']);
  });

  it('re-checks redirects and blocks redirects to private IPs or DNS rebinding', async () => {
    const mockFetch: typeof fetch = async () => {
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data' },
        }),
      );
    };
    await expect(
      safeFetch('https://shop.example.com/start', { resolver: publicDns, fetchImpl: mockFetch }),
    ).rejects.toThrow(SsrfBlockedError);

    let calls = 0;
    const rebindDns: DnsResolver = {
      async lookupAll() {
        calls += 1;
        return Promise.resolve([
          { address: calls === 1 ? '93.184.216.34' : '127.0.0.1', family: 4 },
        ]);
      },
    };
    const redirectSameHost: typeof fetch = async () => {
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: 'https://shop.example.com/next' },
        }),
      );
    };
    await expect(
      safeFetch('https://shop.example.com/start', {
        resolver: rebindDns,
        fetchImpl: redirectSameHost,
      }),
    ).rejects.toThrow(SsrfBlockedError);
  });
});
