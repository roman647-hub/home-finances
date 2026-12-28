import { mkdir, readdir, copyFile, access, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const out = 'public/ocr';
await mkdir(`${out}/core`, { recursive: true });
await mkdir(`${out}/lang`, { recursive: true });
const tesseract = path.dirname(require.resolve('tesseract.js/package.json'));
const core = path.dirname(require.resolve('tesseract.js-core/package.json'));
await copyFile(`${tesseract}/dist/worker.min.js`, `${out}/worker.min.js`);
const assets = ['ocr/worker.min.js'];
for (const name of await readdir(core)) {
  // Only LSTM is used. Include SIMD and non-SIMD variants and their WASM.
  if (/^tesseract-core(?:-simd)?-lstm\.wasm(?:\.js)?$/.test(name)) {
    await copyFile(path.join(core, name), `${out}/core/${name}`);
    assets.push(`ocr/core/${name}`);
  }
}
for (const lang of ['rus', 'eng']) {
  const file = `${out}/lang/${lang}.traineddata.gz`;
  try { await access(file); }
  catch {
    // Build-time download only. The installed app never requests this host.
    const url = `https://raw.githubusercontent.com/naptha/tessdata/gh-pages/4.0.0/${lang}.traineddata.gz`;
    console.log(`Downloading OCR language: ${lang}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`OCR download failed: ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data[0] !== 0x1f || data[1] !== 0x8b) throw new Error('Invalid language archive');
    await writeFile(file, data);
  }
  assets.push(`ocr/lang/${lang}.traineddata.gz`);
}
await writeFile('public/offline-assets.json', JSON.stringify(assets));

// Brand icons are versioned source assets. Never redraw or overwrite them here.
for (const name of ['logo.svg','icon-192.png','icon-512.png','maskable-192.png','maskable-512.png','apple-touch-icon-180.png']) await access(`public/icons/${name}`);
console.log(`Local OCR assets ready (${assets.length} files).`);
