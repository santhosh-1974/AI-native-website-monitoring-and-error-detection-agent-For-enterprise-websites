import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const TARGET_DIRS = ['apps/dashboard/src', 'apps/marketing/src', 'apps/marketing/public'];
const ALLOWED_EXT = new Set(['.ts', '.tsx', '.js', '.css', '.html', '.svg', '.webmanifest']);

const BANNED_RULES = [
  { name: 'Em dash character', regex: /—|&mdash;|&#8212;/ },
  { name: 'CSS gradient', regex: /\b(?:linear|radial|conic)-gradient\s*\(/i },
  { name: 'Pill border-radius', regex: /border-radius\s*:\s*(?:9999px|[7-9]px|\d{2,}px)/i },
  { name: 'rounded-full class', regex: /\brounded-full\b/ },
  {
    name: 'Placeholder or builder badge',
    regex: /\b(?:Lorem ipsum|Made with|Built with|Powered by|Coming soon)\b/i,
  },
  { name: 'Custom cursor image', regex: /cursor\s*:\s*url\s*\(/i },
  { name: 'mousemove listener', regex: /addEventListener\s*\(\s*['"]mousemove['"]/ },
  {
    name: 'Scroll animation hook',
    regex: /\bIntersectionObserver\b|addEventListener\s*\(\s*['"]scroll['"]/,
  },
  {
    name: 'Banned hype word',
    regex:
      /\b(?:seamless|supercharge|cutting-edge|leverage|unlock|elevate|empower|delve|revolutionize)\b/i,
  },
  { name: 'Emoji icon', regex: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u },
];

function walk(dir) {
  let results = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results = results.concat(walk(full));
    } else if (ALLOWED_EXT.has(extname(full))) {
      results.push(full);
    }
  }
  return results;
}

function main() {
  const files = TARGET_DIRS.flatMap(walk);
  const violations = [];

  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      for (const rule of BANNED_RULES) {
        if (rule.regex.test(line)) {
          violations.push({ file, line: i + 1, rule: rule.name });
        }
      }
    }
  }

  if (violations.length > 0) {
    process.stderr.write('Banned pattern scan failed:\n');
    for (const v of violations) {
      process.stderr.write(`  - ${v.file}:${String(v.line)} (${v.rule})\n`);
    }
    process.exit(1);
  }

  process.stdout.write(`Banned pattern scan passed (${String(files.length)} files checked).\n`);
}

main();
