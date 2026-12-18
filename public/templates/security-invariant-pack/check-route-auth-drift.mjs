#!/usr/bin/env node
// Zero-dependency CI Route-Auth Drift Checker (0 LLM tokens, < 1s per PR).
// Flags any new Next.js App Router mutating handler (POST/PUT/PATCH/DELETE) that omits
// an authentication/authorization check and is not explicitly declared in security-invariants.json.

import fs from 'node:fs';
import path from 'node:path';

const MUTATING_EXPORT_RE = /export\s+(?:async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/g;
const DEFAULT_GUARD_PATTERNS = [
  /\brequireAuth\b/,
  /\bgetServerSession\b/,
  /\bauth\s*\(\s*\)/,
  /\bverifyToken\b/,
  /\bverifyWebhookSignature\b/,
  /\bassertTenantAccess\b/,
  /\bcheckPermission\b/,
];

function parseArgs(argv) {
  const args = { config: 'security-invariants.json', root: 'src' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (argv[i] === '--root' && argv[i + 1]) args.root = argv[++i];
  }
  return args;
}

function walkRouteFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkRouteFiles(full, out);
    else if (/^route\.(?:[cm]?[jt]sx?)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function main() {
  const { config: configPath, root } = parseArgs(process.argv.slice(2));
  const cfg = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
    : { public_mutating_routes: [], auth_guard_identifiers: [] };

  const publicAllow = new Map(
    (cfg.public_mutating_routes || []).map((item) => [item.route, item.reason || ''])
  );
  const customPatterns = (cfg.auth_guard_identifiers || []).map(
    (name) => new RegExp(`\\b${String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  );
  const guardPatterns = [...DEFAULT_GUARD_PATTERNS, ...customPatterns];

  const routeFiles = walkRouteFiles(root);
  const violations = [];

  for (const file of routeFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(process.cwd(), file).replaceAll('\\', '/');
    const methods = [...src.matchAll(MUTATING_EXPORT_RE)].map((m) => m[1]);
    if (methods.length === 0) continue;

    const hasGuard = guardPatterns.some((re) => re.test(src));
    if (hasGuard) continue;

    for (const method of methods) {
      const routeKey = `${method} ${rel}`;
      if (!publicAllow.has(routeKey)) {
        violations.push({
          route: routeKey,
          hint: 'Add an auth/ownership guard or explicitly declare it in security-invariants.json with a written rationale.',
        });
      }
    }
  }

  if (violations.length > 0) {
    console.error(`[FAIL] Route-auth drift detected (${violations.length} unguarded mutating route(s)):`);
    for (const v of violations) {
      console.error(`  - ${v.route}: ${v.hint}`);
    }
    process.exit(1);
  }

  console.log(`[PASS] Route-auth drift check passed (${routeFiles.length} route file(s) scanned, 0 unguarded mutations).`);
}

main();
