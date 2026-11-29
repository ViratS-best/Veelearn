// Secret guard for anything this repo is about to commit, publish or push.
//
// The daily SEO pipeline used to hand whatever the agent wrote straight to
// `git add` and then to `gh-pages`. One stale branch was enough to publish a
// live .env. This script is the gate: if a credential-shaped string or a real
// env file shows up in the set, the caller must abort.
//
// Usage:
//   node scripts/check-secrets.mjs                 # tracked + untracked, minus ignored
//   node scripts/check-secrets.mjs <paths...>      # just these files/dirs
//
// Exit codes: 0 clean, 1 findings, 2 usage/scan failure.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_ENV = /(^|\/)\.env(\.(example|sample|template|dist))?$/i;

// Files that are never allowed into git, whatever their content.
const FORBIDDEN_PATH = [
  { re: /(^|\/)\.env(\.local|\.seo|\.aiven|\.production|\.development|\.test)?$/i, why: 'real environment file' },
  { re: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, why: 'private SSH key' },
  { re: /\.(pem|p12|pfx|key|p8)$/i, why: 'private key material' },
  { re: /service[-_]?account.*\.json$/i, why: 'service account credentials' },
  { re: /(^|\/)\.secrets(\/|$)/i, why: 'secrets directory' }
];

// Content that must never be committed. `value` is matched against the text
// after the assignment so placeholders and env lookups can be excluded.
const CONTENT_RULES = [
  { name: 'private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  {
    // `postgres://user:pass@host` in documentation is not a credential.
    name: 'postgres URL with password',
    re: /postgres(?:ql)?:\/\/(?!(?:user|username|pass|password|pwd|xxx|your[-_]?password|\.\.\.)\b)[^\s:/@]+:[^\s@/]+@/i
  },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'Stripe live key', re: /\bsk_live_[A-Za-z0-9]{10,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Resend key', re: /\bre_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    // (?<![.\w:]) keeps `process.env.JWT_SECRET = ...` and `$env:JWT_SECRET = ...`
    // out of it: those assign a variable, they do not write a secret into the file.
    name: 'assigned secret',
    re: /(?<![.\w:])(JWT_SECRET|PGPASSWORD|DB_PASSWORD|MYSQL_PASSWORD|MYSQLPASSWORD|SMTP_PASSWORD|BREVO_API_KEY|RESEND_API_KEY|AIVEN_PASSWORD|HACKCLUBAI_KEY|HACKCLUBAI_AI_KEY|OPENROUTER_API_KEYS?|GROQ_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|SESSION_SECRET)\s*[:=]\s*['"]?([^\s'"]{4,})/
  },
  { name: 'leaked sample credential', re: /\bVirat@123\b/ }
];

// A value that is obviously not a secret.
const PLACEHOLDER = /^(?:your[-_ ]|<|\$|%|process\.env|xxx|changeme|replace|todo|example|null|undefined|true|false|\*+$|\.\.\.$)/i;

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function listRepoFiles() {
  const tracked = run('git', ['ls-files', '-z']);
  if (tracked.status !== 0) throw new Error(`git ls-files failed: ${tracked.stderr.trim()}`);
  const others = run('git', ['ls-files', '-z', '--others', '--exclude-standard']);
  const names = `${tracked.stdout}${others.stdout}`
    .split('\0')
    .map((name) => name.trim())
    .filter(Boolean)
    .filter((name) => !/(^|\/)node_modules\//.test(name));
  return [...new Set(names)];
}

function walk(target) {
  const absolute = path.isAbsolute(target) ? target : path.join(ROOT, target);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return [absolute];
  const out = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    out.push(...walk(path.join(absolute, entry.name)));
  }
  return out;
}

function scan(files) {
  const findings = [];
  for (const file of files) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    const nameMatch = FORBIDDEN_PATH.find((rule) => rule.re.test(relative));
    if (nameMatch && !ALLOWED_ENV.test(relative)) {
      findings.push({ file: relative, line: 0, rule: nameMatch.why, preview: '(file name)' });
      continue;
    }
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (_) {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_BYTES) continue;

    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (_) {
      continue;
    }
    if (text.includes('\u0000')) continue; // binary

    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (line.length > 4000) return;
      for (const rule of CONTENT_RULES) {
        const match = rule.re.exec(line);
        if (!match) continue;
        const value = match[2];
        if (value !== undefined && PLACEHOLDER.test(value)) continue;
        // Show where it is without echoing the credential itself.
        const head = line.slice(0, match.index);
        findings.push({
          file: relative,
          line: index + 1,
          rule: rule.name,
          preview: `${head.trim().slice(-40)}***`
        });
      }
    });
  }
  return findings;
}

function main() {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
  let files;
  if (args.length) {
    files = [...new Set(args.flatMap((target) => walk(target)))];
  } else {
    files = listRepoFiles().map((name) => path.join(ROOT, name));
  }

  const findings = scan(files);
  if (!findings.length) {
    console.log(`secret-scan: clean (${files.length} files checked)`);
    return 0;
  }

  console.error(`secret-scan: ${findings.length} finding(s) — refusing to publish.`);
  for (const finding of findings) {
    const where = finding.line ? `${finding.file}:${finding.line}` : finding.file;
    console.error(`  ${where}  [${finding.rule}]  ${finding.preview}`);
  }
  console.error('Remove the file from the set, or move the value into the environment.');
  return 1;
}

try {
  process.exit(main());
} catch (error) {
  console.error(`secret-scan: could not complete — ${error.message}`);
  process.exit(2);
}
