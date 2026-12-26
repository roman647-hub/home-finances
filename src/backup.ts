import { fingerprint, fromOperation, operationLabels, validateDraft, type Operation } from './domain.ts';

const MAX_RECORDS = 20_000;
export const MAX_BACKUP_SIZE = 8 * 1024 * 1024;
export function encodeBackup(operations: Operation[]) {
  return JSON.stringify({ format: 'home-finances', version: 1,
    exportedAt: new Date().toISOString(), operations }, null, 2);
}

export function decodeBackup(text: string): Operation[] {
  if (new TextEncoder().encode(text).length > MAX_BACKUP_SIZE) throw new Error('Файл больше 8 МБ');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Файл не является корректным JSON'); }
  if (!data || data.format !== 'home-finances' || data.version !== 1 ||
      !Array.isArray(data.operations) || data.operations.length > MAX_RECORDS) {
    throw new Error('Неизвестный формат или версия резервной копии');
  }
  const ids = new Set<string>();
  return data.operations.map((entry: unknown, i: number) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Повреждена запись ${i + 1}`);
    const e = entry as Record<string, unknown>;
    const strings = ['id', 'date', 'time', 'party', 'account', 'createdAt', 'updatedAt'];
    if (strings.some(k => typeof e[k] !== 'string' || (e[k] as string).length > 160) ||
        !e.id || ids.has(e.id as string) || typeof e.type !== 'string' || !Object.hasOwn(operationLabels, e.type) ||
        e.currency !== 'RUB' || !Number.isSafeInteger(e.amountMinor) || (e.amountMinor as number) <= 0 ||
        (e.amountMinor as number) > 99_999_999_999_999 ||
        !Number.isFinite(Date.parse(e.createdAt as string)) || !Number.isFinite(Date.parse(e.updatedAt as string))) {
      throw new Error(`Некорректные поля в записи ${i + 1}`);
    }
    // Explicit allowlist prevents raw OCR, screenshots or unknown data from being imported.
    const op: Operation = {
      id: e.id as string, date: e.date as string, time: e.time as string,
      type: e.type as Operation['type'], amountMinor: e.amountMinor as number, currency: 'RUB',
      party: e.party as string, account: e.account as string,
      createdAt: e.createdAt as string, updatedAt: e.updatedAt as string,
    };
    if (validateDraft(fromOperation(op)).length) throw new Error(`Проверьте данные в записи ${i + 1}`);
    ids.add(op.id);
    return op;
  });
}

// Match existing records one-to-one. Two explicitly confirmed identical
// operations in a backup must both survive restoration into an empty database.
export function planRestore(incoming: Operation[], existing: Operation[]) {
  const existingIds = new Set(existing.map(op => op.id));
  const reservedIds = new Set(incoming.filter(op => existingIds.has(op.id)).map(op => op.id));
  const available = new Map<string, number>();
  for (const op of existing) {
    if (reservedIds.has(op.id)) continue;
    const print = fingerprint(op);
    available.set(print, (available.get(print) ?? 0) + 1);
  }
  const additions: Operation[] = [];
  let skipped = 0;
  for (const op of incoming) {
    if (existingIds.has(op.id)) { skipped++; continue; }
    const print = fingerprint(op);
    const count = available.get(print) ?? 0;
    if (count > 0) { available.set(print, count - 1); skipped++; }
    else additions.push(op);
  }
  return { additions, skipped };
}
