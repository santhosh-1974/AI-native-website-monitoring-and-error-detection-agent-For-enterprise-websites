import { isHostnameAllowed, safeFetch, type DnsResolver } from '@product-name/security';
import { redactText } from './redactor.js';

export interface CrawledPage {
  url: string;
  title: string;
  links: string[];
  buttons: string[];
  inputs: string[];
}

export interface RobotsRule {
  disallow: string[];
}

export function parseRobotsTxt(body: string): RobotsRule {
  const disallow: string[] = [];
  let applies = false;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.split('#')[0]?.trim() ?? '';
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    if (key === 'user-agent') {
      applies = val === '*' || val.toLowerCase().includes('product_name');
    } else if (applies && key === 'disallow' && val) {
      disallow.push(val);
    }
  }
  return { disallow };
}

export function isPathAllowedByRobots(pathname: string, rules: RobotsRule): boolean {
  return !rules.disallow.some((prefix) => pathname.startsWith(prefix));
}

function extractMatches(html: string, regex: RegExp, limit: number): string[] {
  const results: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null && results.length < limit) {
    const val = (match[1] ?? '').replace(/<[^>]+>/g, '').trim();
    if (val) {
      results.push(redactText(val.slice(0, 120)).text);
    }
  }
  return results;
}

export interface CrawlOptions {
  baseUrl: string;
  hostname: string;
  maxPages?: number;
  maxDurationMs?: number;
  userAgent: string;
  resolver?: DnsResolver;
  fetchImpl?: typeof fetch;
}

export async function crawlVerifiedSite(options: CrawlOptions): Promise<CrawledPage[]> {
  const maxPages = Math.min(options.maxPages ?? 10, 25);
  const maxDurationMs = Math.min(options.maxDurationMs ?? 30_000, 60_000);
  const deadline = Date.now() + maxDurationMs;

  const fetchOpts = {
    method: 'GET' as const,
    allowedHostname: options.hostname,
    headers: { 'user-agent': options.userAgent },
    maxRedirects: 3,
    timeoutMs: 8_000,
    ...(options.resolver ? { resolver: options.resolver } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  };

  let robots: RobotsRule = { disallow: [] };
  try {
    const robotsRes = await safeFetch(`https://${options.hostname}/robots.txt`, fetchOpts);
    if (robotsRes.ok) {
      robots = parseRobotsTxt((await robotsRes.text()).slice(0, 16_384));
    }
  } catch {
    robots = { disallow: [] };
  }

  const visited = new Set<string>();
  const queue: string[] = [options.baseUrl];
  const pages: CrawledPage[] = [];

  while (queue.length > 0 && pages.length < maxPages && Date.now() < deadline) {
    const nextUrl = queue.shift();
    if (!nextUrl || visited.has(nextUrl)) continue;
    visited.add(nextUrl);

    let parsed: URL;
    try {
      parsed = new URL(nextUrl);
    } catch {
      continue;
    }
    if (!isHostnameAllowed(parsed.hostname, options.hostname, false)) continue;
    if (!isPathAllowedByRobots(parsed.pathname, robots)) continue;

    let res: Response;
    try {
      res = await safeFetch(parsed.toString(), fetchOpts);
    } catch {
      continue;
    }
    if (!res.ok) continue;
    const html = (await res.text()).slice(0, 100_000);

    const title =
      extractMatches(html, /<title[^>]*>([^<]{1,160})<\/title>/gi, 1)[0] ?? parsed.pathname;
    const hrefs = extractMatches(html, /href=["']([^"']+)["']/gi, 40);
    const sameHostLinks: string[] = [];
    for (const href of hrefs) {
      try {
        const resolved = new URL(href, parsed);
        if (
          resolved.protocol === 'https:' &&
          isHostnameAllowed(resolved.hostname, options.hostname, false) &&
          isPathAllowedByRobots(resolved.pathname, robots)
        ) {
          resolved.hash = '';
          const clean = resolved.toString();
          sameHostLinks.push(clean);
          if (!visited.has(clean) && !queue.includes(clean)) {
            queue.push(clean);
          }
        }
      } catch {
        continue;
      }
    }

    pages.push({
      url: parsed.toString(),
      title,
      links: [...new Set(sameHostLinks)].slice(0, 20),
      buttons: extractMatches(html, /<button[^>]*>([\s\S]*?)<\/button>/gi, 15),
      inputs: extractMatches(html, /name=["']([A-Za-z0-9_-]{1,64})["']/gi, 15),
    });
  }

  return pages;
}
