import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highContrast, recognizeWithFallback } from '../src/ocr-strategy.ts';

test('dark screenshot: black background and gray bubbles become white, text becomes black', () => {
  const input = new Uint8Array([0, 0, 0, 0, 68, 68, 72, 90, 130, 230, 255]);
  assert.deepEqual([...highContrast(input)], [255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0]);
  assert.equal(input[10], 255, 'original pixels are unchanged');
});

test('light screenshots retain dark text and a white background', () => {
  assert.deepEqual([...highContrast(new Uint8Array([255, 255, 255, 255, 240, 40, 0]))], [255, 255, 255, 255, 255, 0, 0]);
  assert.throws(() => highContrast(new Uint8Array()));
});

test('an original that yields an operation is not preprocessed or replaced', async () => {
  const sms = 'Оплата 100р Карта*1234 Тест Баланс 500р 12:00';
  const result = await recognizeWithFallback(async () => ({ data: { text: sms } }), 'original', async () => {
    throw new Error('Successful input must not be changed');
  });
  assert.equal(result, sms);
});

test('retry when only headers and delivery times were found, then parse withdrawal', async () => {
  const calls: string[] = [];
  const sms = 'Снятие 2000р Карта *1234 Банкомат Баланс 1000р 13:21 13:22';
  const result = await recognizeWithFallback(async (input: string) => {
    calls.push(input);
    return { data: { text: input === 'original' ? 'VTB\n13:22\nпятница, 25 декабря' : sms } };
  }, 'original', async () => 'contrast');
  assert.equal(result, sms);
  assert.deepEqual(calls, ['original', 'contrast']);
});

test('an OCR error or cancellation is not hidden by a second attempt', async () => {
  await assert.rejects(recognizeWithFallback(async () => { throw new Error('cancelled'); }, 'original', async () => 'contrast'), /cancelled/);
});
