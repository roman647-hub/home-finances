import { mkdir, readdir, copyFile, access, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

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

// Small code-drawn app icons; no external fonts, images or generation services.
function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([len, name, data, crc]);
}
await mkdir('public/icons', { recursive: true });
for (const size of [192, 512]) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = x / size, b = y / size;
      const wallet = a > .22 && a < .78 && b > .31 && b < .69;
      const clasp = a > .57 && a < .78 && b > .44 && b < .56;
      const dot = (a - .65) ** 2 + (b - .50) ** 2 < .014 ** 2;
      const color = dot ? [245,244,238] : clasp ? [21,61,54] : wallet ? [226,238,172] : [21,61,54];
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw.set([...color, 255], i);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  await writeFile(`public/icons/icon-${size}.png`, Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}
console.log(`Local OCR assets ready (${assets.length} files).`);
