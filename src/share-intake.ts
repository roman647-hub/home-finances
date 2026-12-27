export const MAX_TEXT = 32_000;
export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
export const MAX_BODY_BYTES = MAX_TOTAL_BYTES + 256 * 1024;
export const SHARE_TTL = 3 * 60_000;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export interface SharedPayload { text: string; files: File[] }

export function validateImages(files: File[]): void {
  if (files.length > MAX_FILES) throw new Error('Можно принять не более трех изображений за один раз');
  if (files.some(f => !IMAGE_TYPES.includes(f.type) || !f.size || f.size > MAX_FILE_BYTES)) {
    throw new Error('Нужны PNG, JPG или WebP размером до 20 МБ каждый');
  }
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_TOTAL_BYTES) throw new Error('Общий размер изображений больше 30 МБ');
}

export function parseShareForm(form: FormData): SharedPayload {
  for (const [key] of form) if (!['title', 'text', 'url', 'images'].includes(key)) throw new Error('Неизвестный параметр приема');
  const field = (key: string) => {
    const values = form.getAll(key);
    if (values.length > 1 || values.some(v => typeof v !== 'string')) throw new Error('Повторяющийся параметр приема');
    return (values[0] as string | undefined) ?? '';
  };
  const text = field('text'), title = field('title'), url = field('url');
  if (text.length + title.length + url.length > MAX_TEXT) throw new Error('Передано слишком много текста');
  const looksLikeSMS = (s: string) => /(?:^|\n)(?:Оплата|Перевод|Поступление|Снятие|Списание)(?:\s|\d)/iu.test(s.trim());
  const selected = text.trim() ? text : looksLikeSMS(title) ? title : looksLikeSMS(url) ? url : '';
  const values = form.getAll('images');
  if (values.some(v => typeof v === 'string')) throw new Error('Вместо изображения передан текст');
  const files = values as File[];
  validateImages(files);
  if (!selected.trim() && !files.length) throw new Error('Текст SMS или изображение не получены');
  return { text: selected, files };
}

export async function readShareRequest(request: Request): Promise<SharedPayload> {
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) throw new Error('Неподдерживаемый формат приема');
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new Error('Данные слишком большие');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Пустой запрос');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('Данные слишком большие'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  // Blob.type lowercases its entire value, including Chrome's case-sensitive
  // multipart boundary. Preserve the original header on the Response instead.
  const body = new Blob(chunks as BlobPart[]);
  return parseShareForm(await new Response(body, {
    headers: { 'Content-Type': request.headers.get('content-type')! },
  }).formData());
}

// RAM only. A worker restart loses unacknowledged input, not saved bank records.
export class ShareInbox {
  private items = new Map<string, { payload: SharedPayload; expires: number; owner?: string }>();
  private now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  private clean() { for (const [id, item] of this.items) if (item.expires <= this.now()) this.items.delete(id); }
  put(payload: SharedPayload): string {
    this.clean();
    const bytes = [...this.items.values()].reduce((s, i) => s + i.payload.files.reduce((n, f) => n + f.size, 0), 0);
    if (this.items.size >= 4 || bytes + payload.files.reduce((s, f) => s + f.size, 0) > 40 * 1024 * 1024) throw new Error('Очередь приема заполнена');
    const id = crypto.randomUUID();
    this.items.set(id, { payload, expires: this.now() + SHARE_TTL });
    return id;
  }
  take(id: string, owner: string): SharedPayload | null {
    this.clean();
    const item = this.items.get(id);
    if (!item || (item.owner && item.owner !== owner)) return null;
    item.owner = owner;
    return item.payload;
  }
  ack(id: string, owner: string) {
    const item = this.items.get(id);
    if (item?.owner === owner) this.items.delete(id);
  }
  expire() { this.clean(); }
}
