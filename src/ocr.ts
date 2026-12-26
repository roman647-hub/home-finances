import { createWorker, OEM, PSM, type ImageLike, type Worker } from 'tesseract.js';
import { highContrast, recognizeWithFallback } from './ocr-strategy';

const base = new URL(import.meta.env.BASE_URL, location.origin);
let active: Worker | null = null;
let generation = 0;

async function worker(onProgress: (progress: number, status: string) => void, token: number) {
  if (token !== generation) throw new Error('Распознавание отменено');
  const w = await createWorker(['rus', 'eng'], OEM.LSTM_ONLY, {
    workerPath: new URL('ocr/worker.min.js', base).href,
    corePath: new URL('ocr/core/', base).href,
    langPath: new URL('ocr/lang/', base).href,
    workerBlobURL: false,
    // Do not create a second persistent copy of OCR assets in IndexedDB.
    cacheMethod: 'none',
    logger: m => onProgress(m.progress ?? 0, m.status),
  });
  if (token !== generation) { await w.terminate(); throw new Error('Распознавание отменено'); }
  active = w;
  try {
    await w.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
    return w;
  } catch (error) {
    if (active === w) active = null;
    await w.terminate();
    throw error;
  }
}

export async function cancelOCR() {
  generation++;
  const w = active; active = null;
  await w?.terminate();
}

export async function warmupOCR(onProgress: (progress: number, status: string) => void) {
  let w: Worker | null = null;
  try {
    w = await worker(onProgress, generation);
    const canvas = document.createElement('canvas');
    canvas.width = 300; canvas.height = 100;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 300, 100);
    ctx.fillStyle = '#000'; ctx.font = '32px sans-serif'; ctx.fillText('Test 123', 15, 60);
    await w.recognize(canvas);
  } finally {
    if (active === w) active = null;
    await w?.terminate();
  }
}

export async function recognize(file: File, onProgress: (progress: number, status: string) => void) {
  let bitmap: ImageBitmap | null = null;
  let w: Worker | null = null;
  const token = generation;
  try {
    bitmap = await createImageBitmap(file);
    if (bitmap.width * bitmap.height > 32_000_000) throw new Error('Изображение слишком большое. Обрежьте его до области SMS.');
    w = await worker(onProgress, token);
    return await recognizeWithFallback<ImageLike>(input => w!.recognize(input), file, async () => {
      if (token !== generation) throw new Error('Распознавание отменено');
      onProgress(0, 'enhancing image contrast');
      const canvas = document.createElement('canvas');
      canvas.width = bitmap!.width; canvas.height = bitmap!.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap!, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const gray = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < gray.length; i++) {
        const offset = i * 4;
        gray[i] = Math.round(.299 * image.data[offset] + .587 * image.data[offset + 1] + .114 * image.data[offset + 2]);
      }
      const contrast = highContrast(gray);
      for (let i = 0; i < contrast.length; i++) {
        const offset = i * 4;
        image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = contrast[i];
        image.data[offset + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      return canvas;
    });
  } finally {
    bitmap?.close();
    if (active === w) active = null;
    await w?.terminate();
  }
}
