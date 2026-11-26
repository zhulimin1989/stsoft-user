import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const MAX_MIGRATION_LOCK_MS = 5000;

export function protectMigrationUrl(raw) {
  if (!raw) throw new Error('Explicit User DATABASE_URL is required');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname === '/') {
    throw new Error('A PostgreSQL User database target is required');
  }
  const options = url.searchParams.get('options') || '';
  const setting = /(?:^|\s)-c\s*lock_timeout=(\d+(?:ms|s|min)?)\b/g;
  let budget = MAX_MIGRATION_LOCK_MS;
  const remaining = options.replace(setting, (_match, value) => {
    const [, count, unit] = value.match(/^(\d+)(ms|s|min)?$/);
    const ms = Number(count) * ({ms: 1, s: 1000, min: 60000}[unit || 'ms']);
    if (!Number.isSafeInteger(ms)) throw new Error('Invalid migration lock budget');
    if (ms > 0) budget = Math.min(budget, ms);
    return ' ';
  }).trim();
  if (/lock_timeout/i.test(remaining)) throw new Error('Ambiguous migration lock options');
  url.searchParams.set('options', `${remaining ? remaining + ' ' : ''}-c lock_timeout=${budget}`);
  return url.toString();
}

export function main() {
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const target = protectMigrationUrl(process.env.DATABASE_URL);
    const result = spawnSync(process.execPath, [
      path.join(root, 'apps/api/node_modules/prisma/build/index.js'),
      'migrate', 'deploy', '--schema', path.join(root, 'apps/api/prisma/schema.prisma'),
    ], { cwd: path.join(root, 'apps/api'), env: { ...process.env, DATABASE_URL: target }, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } catch {
    // Connection strings can contain credentials. Do not copy parser/engine errors into this log.
    console.error('User migration entry failed; explicit target and bounded lock options are required');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
