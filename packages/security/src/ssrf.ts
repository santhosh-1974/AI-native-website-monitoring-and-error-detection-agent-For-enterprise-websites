import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class SsrfBlockedError extends Error {
  public readonly reason: string;

  public constructor(reason: string) {
    super(`Blocked URL by SSRF guard: ${reason}`);
    this.name = 'SsrfBlockedError';
    this.reason = reason;
  }
}

export interface DnsResolver {
  lookupAll(hostname: string): Promise<ReadonlyArray<{ address: string; family: number }>>;
}

export const defaultDnsResolver: DnsResolver = {
  async lookupAll(hostname: string) {
    return lookup(hostname, { all: true, order: 'verbatim' });
  },
};

function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

export function isBlockedIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  if (!octets) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isBlockedIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0] ?? '';
  if (normalized === '::' || normalized === '::1') {
    return true;
  }
  const mappedPrefix = '::ffff:';
  if (normalized.startsWith(mappedPrefix)) {
    const rest = normalized.slice(mappedPrefix.length);
    if (isIP(rest) === 4) {
      return isBlockedIpv4(rest);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1] ?? '0', 16);
      const lo = Number.parseInt(hexMatch[2] ?? '0', 16);
      const ipv4 = `${String((hi >> 8) & 255)}.${String(hi & 255)}.${String((lo >> 8) & 255)}.${String(lo & 255)}`;
      return isBlockedIpv4(ipv4);
    }
    return true;
  }
  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(normalized)) {
    return true;
  }
  return false;
}

export function isBlockedIp(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    return isBlockedIpv4(address);
  }
  if (version === 6) {
    return isBlockedIpv6(address);
  }
  return true;
}

export interface ValidatedSiteUrl {
  url: URL;
  hostname: string;
}

/**
 * Validates customer-supplied site URLs per BACKEND_SCHEMA.md section 6:
 * https only, no credentials, no IP literal, normalized hostname <= 253 chars, port 443 only.
 */
export function validateSiteBaseUrl(rawUrl: string): ValidatedSiteUrl {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError('Malformed URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Only https URLs are allowed');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError('Credentials in URL are not allowed');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new SsrfBlockedError('Only default port 443 is allowed');
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const unwrappedHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (unwrappedHost === '' || unwrappedHost.length > 253) {
    throw new SsrfBlockedError('Hostname is missing or exceeds 253 characters');
  }
  if (isIP(unwrappedHost) !== 0) {
    throw new SsrfBlockedError('IP address literals are not allowed');
  }
  if (
    unwrappedHost === 'localhost' ||
    unwrappedHost.endsWith('.localhost') ||
    unwrappedHost.endsWith('.local') ||
    unwrappedHost.endsWith('.internal')
  ) {
    throw new SsrfBlockedError('Local or internal hostnames are not allowed');
  }
  if (!unwrappedHost.includes('.')) {
    throw new SsrfBlockedError('Hostname must be a fully qualified domain name');
  }

  parsed.hostname = unwrappedHost;
  return { url: parsed, hostname: unwrappedHost };
}

export interface GuardedTarget {
  url: URL;
  hostname: string;
  resolvedAddresses: ReadonlyArray<string>;
}

export interface SsrfGuardOptions {
  allowedHostname?: string;
  allowSubdomains?: boolean;
  resolver?: DnsResolver;
}

export function isHostnameAllowed(
  hostname: string,
  allowedHostname: string,
  allowSubdomains = false,
): boolean {
  const actual = hostname.toLowerCase().replace(/\.$/, '');
  const allowed = allowedHostname.toLowerCase().replace(/\.$/, '');
  if (actual === allowed) {
    return true;
  }
  return allowSubdomains && actual.endsWith(`.${allowed}`);
}

/**
 * Full SSRF guard: validates URL, optional hostname allowlist, resolves DNS,
 * and rejects any private, loopback, link-local, metadata, or reserved IP.
 */
export async function assertSafeUrl(
  rawUrl: string,
  options: SsrfGuardOptions = {},
): Promise<GuardedTarget> {
  const { url, hostname } = validateSiteBaseUrl(rawUrl);

  if (
    options.allowedHostname !== undefined &&
    !isHostnameAllowed(hostname, options.allowedHostname, options.allowSubdomains)
  ) {
    throw new SsrfBlockedError(`Hostname ${hostname} is not allowed`);
  }

  const resolver = options.resolver ?? defaultDnsResolver;
  let records: ReadonlyArray<{ address: string; family: number }>;
  try {
    records = await resolver.lookupAll(hostname);
  } catch {
    throw new SsrfBlockedError(`DNS resolution failed for ${hostname}`);
  }

  if (records.length === 0) {
    throw new SsrfBlockedError(`No DNS records found for ${hostname}`);
  }

  const addresses: string[] = [];
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new SsrfBlockedError(`Resolved IP address is blocked`);
    }
    addresses.push(record.address);
  }

  return { url, hostname, resolvedAddresses: addresses };
}

export interface SafeFetchOptions extends SsrfGuardOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  maxRedirects?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Performs an HTTP fetch while re-validating the initial URL and every redirect
 * hop through the SSRF guard (manual redirect handling prevents SSRF bypass).
 */
export async function safeFetch(
  initialUrl: string,
  options: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchImpl = options.fetchImpl ?? fetch;

  let currentUrl = initialUrl;
  let currentMethod = options.method ?? 'GET';

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await assertSafeUrl(currentUrl, options);
    const init: RequestInit = {
      method: currentMethod,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (options.headers !== undefined) {
      init.headers = options.headers;
    }
    if (options.body !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
      init.body = options.body;
    }

    const response = await fetchImpl(target.url.toString(), init);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return response;
      }
      if (hop === maxRedirects) {
        throw new SsrfBlockedError('Too many redirects');
      }
      currentUrl = new URL(location, target.url).toString();
      if (response.status === 301 || response.status === 302 || response.status === 303) {
        currentMethod = 'GET';
      }
      continue;
    }

    return response;
  }

  throw new SsrfBlockedError('Too many redirects');
}
