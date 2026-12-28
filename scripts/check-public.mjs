import { readdir } from 'node:fs/promises';
const allowed = new Set([
  'icons/logo.svg', 'icons/maskable-192.png', 'icons/maskable-512.png', 'icons/apple-touch-icon-180.png',
  'icons/icon-192.png', 'icons/icon-512.png', 'offline-assets.json',
  'ocr/worker.min.js', 'ocr/lang/rus.traineddata.gz', 'ocr/lang/eng.traineddata.gz',
  'ocr/core/tesseract-core-lstm.wasm', 'ocr/core/tesseract-core-lstm.wasm.js',
  'ocr/core/tesseract-core-simd-lstm.wasm', 'ocr/core/tesseract-core-simd-lstm.wasm.js',
]);
async function check(path = 'public', prefix = '') {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error('Public folder contains an unexpected link');
    if (entry.isDirectory()) await check(`${path}/${entry.name}`, `${name}/`);
    else if (!entry.isFile() || !allowed.has(name)) throw new Error('Public folder contains an unexpected file; build stopped');
  }
}
await check();
console.log('Public asset allowlist checked.');
