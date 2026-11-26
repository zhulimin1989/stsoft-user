#!/usr/bin/env node
/**
 * Local inbox for Logto's HTTP SMS connector.
 * Logto POSTs { to, type, payload: { code } } here; we print the code and
 * persist the last 50 messages so `pnpm logto:bootstrap` / tests can read them.
 */
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const inboxPath = join(dir, '.sms-inbox.json');
const port = Number(process.env.LOGTO_SMS_DEV_PORT || 8899);
const expectedAuth = process.env.LOGTO_SMS_DEV_TOKEN || 'Bearer spike-shared-secret';

function loadInbox() {
  try {
    const parsed = JSON.parse(readFileSync(inboxPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveInbox(entries) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(inboxPath, `${JSON.stringify(entries.slice(0, 50), null, 2)}\n`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  res.setHeader('content-type', 'application/json');

  if (req.method === 'GET' && url.pathname === '/health') {
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/inbox') {
    res.end(JSON.stringify(loadInbox()));
    return;
  }

  if (req.method !== 'POST' || url.pathname !== '/send') {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }

  const auth = req.headers.authorization || '';
  if (expectedAuth && auth !== expectedAuth) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = {};
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'invalid json' }));
    return;
  }

  const entry = {
    at: new Date().toISOString(),
    to: body.to,
    type: body.type,
    code: body.payload?.code,
    payload: body.payload ?? null,
  };
  const inbox = [entry, ...loadInbox()];
  saveInbox(inbox);
  console.log(`[logto-sms] ${entry.type || 'SMS'} → ${entry.to} code=${entry.code}`);
  res.statusCode = 202;
  res.end(JSON.stringify({ ok: true }));
});

server.listen(port, '0.0.0.0', () => {
  console.log(`[logto-sms] inbox listening on http://127.0.0.1:${port}/send`);
  console.log(`[logto-sms] GET /inbox for recent codes (${inboxPath})`);
});
