import { resolveTxt } from 'node:dns/promises';
import { safeFetch, type DnsResolver } from '@product-name/security';

export interface DnsTxtResolver {
  resolveTxtRecords(domain: string): Promise<ReadonlyArray<string>>;
}

export const defaultDnsTxtResolver: DnsTxtResolver = {
  async resolveTxtRecords(domain: string) {
    const records = await resolveTxt(domain);
    return records.map((chunks) => chunks.join(''));
  },
};

export function getVerificationDnsName(hostname: string): string {
  return `_product-name-verify.${hostname.toLowerCase()}`;
}

export function getVerificationHttpPath(): string {
  return '/.well-known/product-name-verify.txt';
}

export async function checkDnsTxtVerification(
  hostname: string,
  expectedToken: string,
  resolver: DnsTxtResolver = defaultDnsTxtResolver,
): Promise<boolean> {
  const recordName = getVerificationDnsName(hostname);
  try {
    const values = await resolver.resolveTxtRecords(recordName);
    return values.some((value) => value.trim() === expectedToken);
  } catch {
    return false;
  }
}

export async function checkHttpFileVerification(
  hostname: string,
  expectedToken: string,
  options: { resolver?: DnsResolver | undefined; fetchImpl?: typeof fetch | undefined } = {},
): Promise<boolean> {
  const url = `https://${hostname.toLowerCase()}${getVerificationHttpPath()}`;
  try {
    const fetchOpts: {
      method: 'GET';
      allowedHostname: string;
      maxRedirects: number;
      timeoutMs: number;
      resolver?: DnsResolver;
      fetchImpl?: typeof fetch;
    } = {
      method: 'GET',
      allowedHostname: hostname,
      maxRedirects: 2,
      timeoutMs: 8_000,
    };
    if (options.resolver !== undefined) {
      fetchOpts.resolver = options.resolver;
    }
    if (options.fetchImpl !== undefined) {
      fetchOpts.fetchImpl = options.fetchImpl;
    }
    const response = await safeFetch(url, fetchOpts);
    if (!response.ok) {
      return false;
    }
    const text = (await response.text()).slice(0, 1024).trim();
    return text === expectedToken;
  } catch {
    return false;
  }
}
