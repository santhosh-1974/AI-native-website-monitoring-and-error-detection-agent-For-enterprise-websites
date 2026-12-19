import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const FORBIDDEN_PATHS = [
  /^\.env$/,
  /^\.env\.(?!example$).+/,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^docs\/files\.zip$/,
];

const SECRET_PATTERNS = [
  { name: 'Private key header', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub classic token', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub fine-grained token', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Anthropic API key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'AWS access key ID', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  {
    name: 'Hardcoded assignment',
    regex:
      /\b(?:ANTHROPIC_API_KEY|GITHUB_APP_PRIVATE_KEY|GITHUB_OAUTH_CLIENT_SECRET|MASTER_KEY|SESSION_SECRET|S3_SECRET_ACCESS_KEY|SMTP_PASSWORD|DATABASE_URL)(?:\s*=\s*['"]?|\s*:\s*['"])(?!\$\{|test|synthetic|example|validate)[A-Za-z0-9+/=_-]{16,}/,
  },
];

function listTrackedFiles() {
  const output = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  return output.split('\0').filter((entry) => entry.length > 0);
}

function isBinary(buffer) {
  return buffer.includes(0);
}

function main() {
  const files = listTrackedFiles();
  const findings = [];

  for (const filePath of files) {
    if (FORBIDDEN_PATHS.some((pattern) => pattern.test(filePath))) {
      findings.push({ filePath, line: 0, rule: 'Forbidden tracked file path' });
      continue;
    }

    if (filePath === 'scripts/secret-scan.mjs') {
      continue;
    }

    let buffer;
    try {
      buffer = readFileSync(filePath);
    } catch {
      continue;
    }

    if (isBinary(buffer)) {
      continue;
    }

    const lines = buffer.toString('utf8').split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.regex.test(line)) {
          findings.push({ filePath, line: index + 1, rule: pattern.name });
        }
      }
    }
  }

  if (findings.length > 0) {
    process.stderr.write('Secret scan failed:\n');
    for (const finding of findings) {
      process.stderr.write(`  - ${finding.filePath}:${String(finding.line)} (${finding.rule})\n`);
    }
    process.exit(1);
  }

  process.stdout.write(`Secret scan passed (${String(files.length)} tracked files checked).\n`);
}

main();
