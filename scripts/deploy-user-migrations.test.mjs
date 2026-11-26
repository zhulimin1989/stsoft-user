import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { protectMigrationUrl } from './deploy-user-migrations.mjs';

test('bounds absent/unlimited budgets, preserves stronger budgets and unrelated options', () => {
  const base = 'postgresql://user:password@127.0.0.1/owned_test?schema=public';
  assert.equal(new URL(protectMigrationUrl(base)).searchParams.get('options'), '-c lock_timeout=5000');
  const existing = new URL(base); existing.searchParams.set('options', '-c statement_timeout=2s -c lock_timeout=750');
  const protectedUrl = new URL(protectMigrationUrl(existing.toString()));
  assert.equal(protectedUrl.searchParams.get('options'), '-c statement_timeout=2s -c lock_timeout=750');
  assert.equal(protectedUrl.searchParams.get('schema'), 'public');
  existing.searchParams.set('options', '-c lock_timeout=0');
  assert.equal(new URL(protectMigrationUrl(existing.toString())).searchParams.get('options'), '-c lock_timeout=5000');
  assert.throws(() => protectMigrationUrl(''), /Explicit/);
  assert.throws(() => protectMigrationUrl('file:///tmp/database'), /PostgreSQL/);
  existing.searchParams.set('options', '--lock_timeout=20s');
  assert.throws(() => protectMigrationUrl(existing.toString()), /Ambiguous/);
});

test('exact history policy rejects SQL drift, bypassed entry and a second unprotected migration', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'eac12-lock-policy-'));
  const run = () => spawnSync(process.execPath, ['scripts/check-migration-lock-timeout.mjs'], { cwd: fixture, encoding: 'utf8', windowsHide: true });
  try {
    fs.mkdirSync(path.join(fixture, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(fixture, 'apps/api'), { recursive: true });
    for (const file of ['scripts/check-migration-lock-timeout.mjs', 'scripts/deploy-user-migrations.mjs', 'scripts/migration-session-protection.policy.json', 'apps/api/package.json', 'apps/api/prisma/migrations/20260917000100_tenant_billing_account_id/migration.sql']) {
      fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true }); fs.copyFileSync(file, path.join(fixture, file));
    }
    assert.equal(run().status, 0);
    const sql = path.join(fixture, 'apps/api/prisma/migrations/20260917000100_tenant_billing_account_id/migration.sql');
    const original = fs.readFileSync(sql); fs.appendFileSync(sql, '\nALTER TABLE tenants ADD COLUMN drift TEXT;');
    assert.equal(run().status, 1); fs.writeFileSync(sql, original);
    const pkg = path.join(fixture, 'apps/api/package.json'), originalPackage = fs.readFileSync(pkg);
    const changed = JSON.parse(originalPackage); changed.scripts['prisma:migrate:prod'] = 'prisma migrate deploy';
    fs.writeFileSync(pkg, JSON.stringify(changed)); assert.equal(run().status, 1); fs.writeFileSync(pkg, originalPackage);
    const runner = path.join(fixture, 'scripts/deploy-user-migrations.mjs'), originalRunner = fs.readFileSync(runner);
    fs.appendFileSync(runner, '\n// unreviewed entry drift\n'); assert.equal(run().status, 1); fs.writeFileSync(runner, originalRunner);
    // The same directory name in another migration tree is not the approved file.
    const collision = path.join(fixture, 'apps/api/prisma/admin/migrations/20260917000100_tenant_billing_account_id');
    fs.mkdirSync(collision, { recursive: true });
    fs.writeFileSync(path.join(collision, 'migration.sql'), 'ALTER TABLE tenants ADD COLUMN collision TEXT;');
    assert.equal(run().status, 1); fs.rmSync(collision, { recursive: true });
    const fresh = path.join(fixture, 'apps/api/prisma/migrations/20990101000000_unprotected'); fs.mkdirSync(fresh);
    fs.writeFileSync(path.join(fresh, 'migration.sql'), 'ALTER TABLE tenants ADD COLUMN unprotected TEXT;');
    assert.equal(run().status, 1);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});
