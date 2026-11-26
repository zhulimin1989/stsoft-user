#!/usr/bin/env node
/**
 * Shadow-import domestic users into Logto without passwords.
 *
 *   node scripts/import-logto-users.mjs --from-file users.json            # dry-run
 *   node scripts/import-logto-users.mjs --from-file users.json --apply    # write Logto
 *   node scripts/import-logto-users.mjs --from-file users.json --apply --copy-local
 *
 * Source rows: { id, phone, email, nickname, authingSub }.
 * Phone may be plaintext or EMAIL_PHONE_ENCRYPTION_KEY ciphertext.
 * Passwords are never read or written.
 *
 * Re-running is safe: an existing Logto user with the same phone/email is reused
 * and tagged with customData.legacyUserId. Conflicts are counted, not merged.
 */
import { createRequire } from 'node:module';
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const apiDir = resolve(here, '..');
const require = createRequire(join(apiDir, 'package.json'));
const { PrismaClient } = require('@prisma/client');

const UNUSABLE_PASSWORD = '!logto-migration:no-local-password';

function loadEnvFile(path) {
  try {
    const text = readFileSync(path, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] == null || process.env[key] === '') process.env[key] = value;
    }
  } catch {
    // optional
  }
}

loadEnvFile(join(apiDir, '.env'));
loadEnvFile(resolve(apiDir, '../../deploy/logto/.env.generated'));

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) return true;
  return value;
}

const apply = process.argv.includes('--apply');
const copyLocal = process.argv.includes('--copy-local');
const limit = Number(arg('--limit', '0')) || 0;
const fromFile = arg('--from-file', '');
const reportPath = arg('--report', resolve(apiDir, '../../deploy/logto/.import-report.json'));

function normalizeMainlandPhone(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/[\s-]/g, '') : '';
  if (!raw) return undefined;
  const withoutCountryCode = raw.startsWith('+86')
    ? raw.slice(3)
    : raw.startsWith('86') && raw.length === 13
      ? raw.slice(2)
      : raw;
  return /^1[3-9]\d{9}$/.test(withoutCountryCode) ? withoutCountryCode : undefined;
}

function decryptField(stored, hexKey) {
  if (stored == null || stored === '') return null;
  if (!hexKey || !/^[0-9a-fA-F]{64}$/.test(hexKey)) return stored;
  try {
    const raw = Buffer.from(stored, 'base64');
    if (raw.length < 17) return stored;
    const master = Buffer.from(hexKey, 'hex');
    const cipherKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('raytone.email-phone.enc'), 32));
    const iv = raw.subarray(0, 16);
    const decipher = createDecipheriv('aes-256-cbc', cipherKey, iv);
    return Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]).toString('utf8');
  } catch {
    return stored;
  }
}

function maskPhone(phone) {
  return phone ? `${phone.slice(0, 3)}****${phone.slice(7)}` : null;
}

function maskEmail(email) {
  if (!email || !email.includes('@')) return null;
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}***@${domain}`;
}

async function readJson(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

async function logtoToken() {
  const endpoint = process.env.LOGTO_ENDPOINT || 'http://localhost:3001';
  const id = process.env.LOGTO_M2M_APP_ID || 'm-default';
  const secret = process.env.LOGTO_M2M_APP_SECRET;
  if (!secret) throw new Error('LOGTO_M2M_APP_SECRET is required');
  const resource = process.env.LOGTO_MANAGEMENT_RESOURCE || 'https://default.logto.app/api';
  const body = new URLSearchParams({ grant_type: 'client_credentials', resource, scope: 'all' });
  const res = await fetch(process.env.LOGTO_MANAGEMENT_TOKEN_ENDPOINT || `${endpoint}/oidc/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await readJson(res);
  if (!res.ok || !json?.access_token) {
    throw new Error(`M2M token failed (${res.status})`);
  }
  return json.access_token;
}

function logtoApi(token) {
  const endpoint = process.env.LOGTO_ENDPOINT || 'http://localhost:3001';
  return async function api(method, path, body) {
    const res = await fetch(`${endpoint}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const json = await readJson(res);
    return { ok: res.ok, status: res.status, json };
  };
}

async function loadRows() {
  if (!fromFile) throw new Error('pass --from-file for now; direct SOURCE_DATABASE_URL export runs inside the source cluster');
  const parsed = JSON.parse(readFileSync(resolve(fromFile), 'utf8'));
  const rows = Array.isArray(parsed) ? parsed : parsed.users;
  if (!Array.isArray(rows)) throw new Error('source file must be an array or { users: [] }');
  return limit > 0 ? rows.slice(0, limit) : rows;
}

function prepare(row, encKey) {
  const phone = normalizeMainlandPhone(decryptField(row.phone, encKey));
  const emailRaw = decryptField(row.email, encKey);
  const email = typeof emailRaw === 'string' && emailRaw.includes('@')
    ? emailRaw.trim().toLowerCase()
    : undefined;
  return {
    id: String(row.id),
    phone,
    email,
    nickname: typeof row.nickname === 'string' ? row.nickname.slice(0, 64) : '',
    authingSub: row.authingSub ? String(row.authingSub) : undefined,
  };
}

async function findLogtoUser(api, prepared) {
  const matches = new Map();
  for (const [field, value] of [
    ['primaryPhone', prepared.phone ? `86${prepared.phone}` : null],
    ['primaryEmail', prepared.email],
  ]) {
    if (!value) continue;
    for (let page = 1; ; page += 1) {
      const res = await api('GET', `/users?search=${encodeURIComponent(value)}&page=${page}&page_size=100`);
      if (!res.ok || !Array.isArray(res.json)) throw new Error('Logto lookup failed');
      for (const user of res.json) {
        if (String(user[field] ?? '').toLowerCase() === value.toLowerCase()) matches.set(user.id, user);
      }
      if (res.json.length < 100) break;
    }
  }
  if (matches.size > 1) throw new Error('phone-email-owner-conflict');
  return [...matches.values()][0] ?? null;
}

async function copyLocalUser(prisma, prepared, stats) {
  const existing = await prisma.user.findUnique({ where: { id: prepared.id }, select: { id: true } });
  if (existing) {
    stats.localSkipped += 1;
    return;
  }
  if (prepared.phone) {
    const phoneOwner = await prisma.user.findUnique({ where: { phone: prepared.phone }, select: { id: true } });
    if (phoneOwner && phoneOwner.id !== prepared.id) {
      stats.localConflicts.push({ id: prepared.id, reason: 'phone-owned-by-other-local-user' });
      return;
    }
  }
  if (prepared.email) {
    const emailOwner = await prisma.user.findUnique({ where: { email: prepared.email }, select: { id: true } });
    if (emailOwner && emailOwner.id !== prepared.id) {
      stats.localConflicts.push({ id: prepared.id, reason: 'email-owned-by-other-local-user' });
      return;
    }
  }
  if (!apply) {
    stats.localWouldInsert += 1;
    return;
  }
  await prisma.user.create({
    data: {
      id: prepared.id,
      email: prepared.email ?? null,
      phone: prepared.phone ?? null,
      password: UNUSABLE_PASSWORD,
      nickname: prepared.nickname || maskPhone(prepared.phone) || 'user',
      isActive: true,
      externalId: prepared.authingSub ?? null,
    },
  });
  stats.localInserted += 1;
}

async function main() {
  const encKey = process.env.EMAIL_PHONE_ENCRYPTION_KEY || '';
  const rows = (await loadRows()).map((row) => prepare(row, encKey));
  const stats = {
    apply,
    copyLocal,
    source: rows.length,
    skippedNoIdentifier: 0,
    emailOnly: 0,
    created: 0,
    reused: 0,
    conflicts: [],
    errors: [],
    localInserted: 0,
    localSkipped: 0,
    localWouldInsert: 0,
    localConflicts: [],
  };
  const usable = [];
  for (const row of rows) {
    if (!row.phone && !row.email) {
      stats.skippedNoIdentifier += 1;
      continue;
    }
    if (!row.phone && row.email) stats.emailOnly += 1;
    usable.push(row);
  }

  const token = await logtoToken();
  const api = logtoApi(token);
  const prisma = copyLocal ? new PrismaClient() : null;
  try {
    for (const row of usable) {
      try {
        const found = await findLogtoUser(api, row);
        if (found) {
          const legacyId = found.customData?.legacyUserId;
          if (legacyId && legacyId !== row.id) {
            stats.conflicts.push({ id: row.id, logtoId: found.id, reason: 'logto-user-linked-to-other-legacy-id' });
            continue;
          }
          if (apply && legacyId !== row.id) {
            const patched = await api('PATCH', `/users/${found.id}`, {
              customData: {
                ...(found.customData ?? {}),
                legacyUserId: row.id,
                authingSub: row.authingSub ?? found.customData?.authingSub ?? null,
              },
            });
            if (!patched.ok) {
              stats.errors.push({ id: row.id, status: patched.status });
              continue;
            }
          }
          stats.reused += 1;
        } else if (!apply) {
          stats.created += 1;
        } else {
          const created = await api('POST', '/users', {
            primaryPhone: row.phone ? `86${row.phone}` : undefined,
            primaryEmail: row.email,
            name: row.nickname || maskPhone(row.phone) || maskEmail(row.email) || 'user',
            customData: { legacyUserId: row.id, authingSub: row.authingSub ?? null },
          });
          if (!created.ok) {
            stats.errors.push({ id: row.id, status: created.status });
            continue;
          }
          stats.created += 1;
        }
        if (copyLocal) await copyLocalUser(prisma, row, stats);
      } catch (error) {
        if (error?.message === 'phone-email-owner-conflict') stats.conflicts.push({ id: row.id, reason: error.message });
        else stats.errors.push({ id: row.id, status: 'exception' });
      }
    }
  } finally {
    if (prisma) await prisma.$disconnect();
  }

  writeFileSync(reportPath, `${JSON.stringify(stats, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({
    apply,
    copyLocal,
    source: stats.source,
    skippedNoIdentifier: stats.skippedNoIdentifier,
    emailOnly: stats.emailOnly,
    created: stats.created,
    reused: stats.reused,
    conflicts: stats.conflicts.length,
    errors: stats.errors.length,
    localInserted: stats.localInserted,
    localSkipped: stats.localSkipped,
    localWouldInsert: stats.localWouldInsert,
    localConflicts: stats.localConflicts.length,
    report: reportPath,
  }));
  if (stats.errors.length || stats.conflicts.length) process.exitCode = 2;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'import failed');
  process.exit(1);
});
