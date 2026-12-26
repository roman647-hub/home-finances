import Dexie, { type Table } from 'dexie';
import { fingerprint, fromOperation, validateDraft, type Operation } from './domain.ts';
import { planRestore } from './backup.ts';

class FinanceDB extends Dexie {
  operations!: Table<Operation, string>;
  constructor() {
    super('home-finances-v1');
    this.version(1).stores({ operations: 'id, date, createdAt' });
  }
}
export const db = new FinanceDB();

export async function saveOperations(items: { operation: Operation; allowDuplicate?: boolean }[]) {
  return db.transaction('rw', db.operations, async () => {
    const all = await db.operations.toArray();
    const ids = new Set(all.map(op => op.id));
    const prints = new Set(all.map(fingerprint));
    let saved = 0, skipped = 0;
    for (const { operation, allowDuplicate } of items) {
      if (validateDraft(fromOperation(operation)).length) throw new Error('Некорректная операция');
      const key = fingerprint(operation);
      if (ids.has(operation.id) || (!allowDuplicate && prints.has(key))) { skipped++; continue; }
      await db.operations.add(operation);
      prints.add(key); ids.add(operation.id); saved++;
    }
    return { saved, skipped };
  });
}

export async function updateOperation(operation: Operation, allowDuplicate = false) {
  return db.transaction('rw', db.operations, async () => {
    if (validateDraft(fromOperation(operation)).length) throw new Error('Некорректная операция');
    if (!await db.operations.get(operation.id)) throw new Error('Операция уже удалена');
    const duplicate = (await db.operations.toArray()).some(op =>
      op.id !== operation.id && fingerprint(op) === fingerprint(operation));
    if (duplicate && !allowDuplicate) throw new Error('Похожая операция уже существует. Подтвердите сохранение повтора.');
    await db.operations.put(operation);
  });
}

export async function restoreOperations(incoming: Operation[]) {
  return db.transaction('rw', db.operations, async () => {
    for (const op of incoming) {
      if (validateDraft(fromOperation(op)).length) throw new Error('Некорректная операция в копии');
    }
    const plan = planRestore(incoming, await db.operations.toArray());
    await db.operations.bulkAdd(plan.additions);
    return { saved: plan.additions.length, skipped: plan.skipped };
  });
}
