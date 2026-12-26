// Diagnostic adapter for the 8-bit grayscale PNG produced by local Tesseract.
// It lets the Node regression runner use the same contrast code as the browser.
import { inflateSync, deflateSync } from 'node:zlib';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const paeth = (a, b, c) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export function decodeGrayPNG(dataURI) {
  const png = Buffer.from(dataURI.split(',')[1], 'base64');
  if (!png.subarray(0, 8).equals(signature)) throw new Error('Invalid diagnostic PNG');
  let width, height;
  const chunks = [];
  for (let p = 8; p < png.length;) {
    const length = png.readUInt32BE(p), type = png.toString('ascii', p + 4, p + 8);
    const data = png.subarray(p + 8, p + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 0 || data[12] !== 0) throw new Error('Expected non-interlaced 8-bit grayscale PNG');
    }
    if (type === 'IDAT') chunks.push(data);
    p += length + 12;
  }
  if (!width || !height || width * height > 32_000_000) throw new Error('Invalid diagnostic dimensions');
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: (width + 1) * height });
  if (raw.length !== (width + 1) * height) throw new Error('Invalid diagnostic pixel data');
  const pixels = new Uint8Array(width * height);
  let cursor = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[cursor++];
    if (filter > 4) throw new Error('Unsupported PNG row filter');
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = x ? pixels[i - 1] : 0, b = y ? pixels[i - width] : 0, c = x && y ? pixels[i - width - 1] : 0;
      const delta = [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter];
      pixels[i] = (raw[cursor++] + delta) & 255;
    }
  }
  return { width, height, pixels };
}

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}
export function encodeGrayPNG(width, height, pixels) {
  const rows = Buffer.alloc((width + 1) * height), header = Buffer.alloc(13);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8;
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
