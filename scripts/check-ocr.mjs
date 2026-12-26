import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { parseNotifications } from '../src/parser.ts';
import { parseAmount } from '../src/domain.ts';
import { highContrast, recognizeWithFallback } from '../src/ocr-strategy.ts';
import { decodeGrayPNG, encodeGrayPNG } from './ocr-png.mjs';

const [, , source, expected] = process.argv;
if (!source || (expected !== undefined && !/^\d+$/.test(expected))) {
  console.error('Usage: npm run test:ocr -- /path/to/screenshot.jpg [expected-operation-count]');
  process.exit(1);
}
await access(source);
// Models are local. Images and recognized text are neither saved nor uploaded.
const worker = await createWorker(['rus', 'eng'], OEM.LSTM_ONLY, {
  langPath: resolve('public/ocr/lang'), cacheMethod: 'none',
});
try {
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  let originalGray = null, attempts = 0;
  const text = await recognizeWithFallback(async input => {
    attempts++;
    const result = await worker.recognize(input, {}, { text: true, imageGrey: input === source });
    if (input === source) originalGray = result.data.imageGrey;
    return result;
  }, source, async () => {
    if (!originalGray) throw new Error('Missing local grayscale image');
    const image = decodeGrayPNG(originalGray);
    return encodeGrayPNG(image.width, image.height, highContrast(image.pixels));
  });
  const { drafts } = parseNotifications(text);
  assert.ok(drafts.length > 0, 'No operations recognized');
  if (expected !== undefined) assert.equal(drafts.length, Number(expected), 'Unexpected operation count');
  const complete = drafts.filter(d => parseAmount(d.amount) !== null && d.account && d.party && d.time);
  console.log(`OCR attempts: ${attempts}; operations: ${drafts.length}; with amount, account, party and time: ${complete.length}.`);
  console.log('Dates still require manual confirmation. Original image and OCR text were not saved.');
} finally {
  await worker.terminate();
}
