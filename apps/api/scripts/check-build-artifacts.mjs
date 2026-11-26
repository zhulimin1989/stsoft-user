import { existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const distRoot = join(apiRoot, 'dist');
const entrypoint = join(distRoot, 'main.js');

function listFiles(directory) {
  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

const entrypointMissing =
  !existsSync(entrypoint)
  || !statSync(entrypoint).isFile()
  || statSync(entrypoint).size === 0;
const unexpectedArtifacts = listFiles(distRoot)
  .map((path) => relative(distRoot, path).split(sep).join('/'))
  .filter(
    (path) =>
      path.startsWith('src/')
      || path.startsWith('scripts/')
      || path.includes('.spec.')
      || path.includes('.test.'),
  );

if (entrypointMissing || unexpectedArtifacts.length > 0) {
  if (entrypointMissing) {
    console.error('Missing build entrypoint: main.js');
  }
  if (unexpectedArtifacts.length > 0) {
    console.error(`Unexpected build artifacts: ${unexpectedArtifacts.join(', ')}`);
  }
  process.exit(1);
}

execFileSync(process.execPath, ['--check', entrypoint], { stdio: 'inherit' });
console.log('Verified build entrypoint: main.js');
