import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, resolve, relative, sep } from 'node:path';

// Copy an explicit source allowlist, never the project directory wholesale.
// In particular: no screenshots, backups, .env files, browser data or dependencies.
const files = [
  '.gitignore', 'README.md', 'package.json', 'package-lock.json',
  'tsconfig.json', 'vite.config.ts', 'index.html', 'playwright.config.ts',
  '.github/workflows/deploy.yml',
  'src/App.tsx', 'src/backup.ts', 'src/domain.ts', 'src/main.tsx',
  'src/ocr.ts', 'src/ocr-strategy.ts', 'src/parser.ts', 'src/pwa.ts',
  'src/storage.ts', 'src/styles.css',
  'src/IntakePanel.tsx', 'src/share-client.ts', 'src/share-intake.ts', 'src/sw.ts',
  'scripts/prepare-ocr.mjs', 'scripts/check-ocr.mjs',
  'scripts/ocr-png.mjs', 'scripts/prepare-publish.mjs',
  'scripts/build-share.mjs', 'scripts/check-public.mjs',
  'tests/domain.test.ts', 'tests/ocr.test.ts', 'tests/storage.test.ts',
  'tests/e2e/app.spec.ts',
  'tests/intake.test.ts', 'tests/service-worker.test.ts', 'tests/e2e/intake.spec.ts',
  'docs/block1-acceptance.md',
  'docs/offline-tools.md',
];
const root = resolve('publish/home-finances-source');
const allowed = new Set(files);
await mkdir(root, { recursive: true });

async function checkDirectory(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    const name = relative(root, path).split(sep).join('/');
    if (entry.isSymbolicLink()) throw new Error(`Unexpected link in upload folder: ${name}`);
    if (entry.isDirectory()) await checkDirectory(path);
    else if (!entry.isFile() || !allowed.has(name)) throw new Error(`Unexpected file in upload folder: ${name}`);
  }
}
// Refuse to prepare a folder that already contains extra files; never delete them.
await checkDirectory(root);
for (const file of files) {
  const destination = resolve(root, file);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(file, destination);
}
console.log(`Prepared ${files.length} source files in ${root}`);
console.log('No upload or publication performed.');
