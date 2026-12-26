import { parseNotifications } from './parser.ts';

/** Preserve successful input. Retry with enhanced contrast only when no SMS are found. */
export async function recognizeWithFallback<T>(
  read: (input: T) => Promise<{ data: { text: string } }>,
  original: T,
  enhance: () => Promise<T>,
): Promise<string> {
  const first = await read(original);
  if (parseNotifications(first.data.text).drafts.length > 0) return first.data.text;
  const second = await read(await enhance());
  return second.data.text;
}

/** Remove gray chat bubbles while retaining text, without scaling the image. */
export function highContrast(gray: Uint8Array): Uint8Array {
  if (gray.length === 0) throw new Error('Пустое изображение');
  let sum = 0;
  for (const pixel of gray) sum += pixel;
  const dark = sum / gray.length < 128;
  const result = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    result[i] = dark ? (gray[i] >= 100 ? 0 : 255) : (gray[i] < 160 ? 0 : 255);
  }
  return result;
}
