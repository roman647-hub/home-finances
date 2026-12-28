import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, resolve, relative, sep } from 'node:path';

// Copy an explicit source allowlist, never the project directory wholesale.
// In particular: no screenshots, backups, .env files, browser data or dependencies.
import { files } from './publish-files.mjs';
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
