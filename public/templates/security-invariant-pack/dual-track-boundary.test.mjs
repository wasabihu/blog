// Zero-dependency dual-track OJ security regression template (Node 22+ `node --test`).
// Every boundary invariant asserts BOTH tracks together:
//   Track 1 (Security): unauthorized/cross-boundary request is cleanly rejected (401/403, never 5xx crash)
//   Track 2 (Business): legitimate authorized request on the SAME route still succeeds (200 PASS -> PASS)

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const VALID_TOKEN = 'local-test-bearer-token';
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function isAllowedHost(hostHeader = '') {
  const raw = String(hostHeader).trim();
  const hostname = raw.startsWith('[')
    ? (raw.slice(1).split(']')[0] || '')
    : raw.split(':')[0];
  return ALLOWED_LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

// Replace this minimal demo handler with your app's real router / test server import.
function createAppServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (!isAllowedHost(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden host' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/catalog') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: ['daily-summary'] }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/pipes/install') {
      if (req.headers.authorization !== `Bearer ${VALID_TOKEN}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, installed: 'synthetic-canary' }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
}

function sendLoopbackRequest(port, { method, path, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('Invariant #1: POST /api/pipes/install rejects unauth/DNS-rebinding cleanly while keeping authorized flow 200', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Track 1A (Security): missing Bearer token -> clean 401/403 (never 5xx crash)
    const unauth = await sendLoopbackRequest(port, {
      method: 'POST',
      path: '/api/pipes/install',
    });
    assert.ok(unauth.status === 401 || unauth.status === 403, `expected 401/403, got ${unauth.status}`);
    assert.ok(unauth.status < 500, '5xx crash must never count as a valid security rejection');

    // Track 1B (Security): DNS rebinding Host header -> clean 403
    const rebind = await sendLoopbackRequest(port, {
      method: 'POST',
      path: '/api/pipes/install',
      headers: {
        Host: `attacker.example:${port}`,
        Authorization: `Bearer ${VALID_TOKEN}`,
      },
    });
    assert.equal(rebind.status, 403);

    // Track 2A (Legit Non-Regression): authorized caller on SAME endpoint stays 200 (PASS -> PASS)
    const legitWrite = await sendLoopbackRequest(port, {
      method: 'POST',
      path: '/api/pipes/install',
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(legitWrite.status, 200, 'authorized caller must not regress');
    assert.equal(JSON.parse(legitWrite.body).ok, true);

    // Track 2B (Legit Non-Regression): public read-only catalog stays 200
    const legitRead = await sendLoopbackRequest(port, {
      method: 'GET',
      path: '/api/catalog',
    });
    assert.equal(legitRead.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
