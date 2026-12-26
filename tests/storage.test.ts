import 'fake-indexeddb/auto';
import { beforeEach, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { db, restoreOperations, saveOperations, updateOperation } from '../src/storage.ts';
import { emptyDraft, toOperation } from '../src/domain.ts';
import { decodeBackup, encodeBackup } from '../src/backup.ts';

beforeEach(async () => { await db.operations.clear(); });
after(async () => { await db.delete(); });
const operation = () => toOperation({ ...emptyDraft(), date: '2026-12-18', time: '12:00', amount: '123,45', party: 'Тест', account: '*1234' });

test('repeated screenshot and repeated backup do not create duplicates, explicit repeat is allowed', async () => {
  const a = operation();
  assert.deepEqual(await saveOperations([{ operation: a }]), { saved: 1, skipped: 0 });
  assert.deepEqual(await saveOperations([{ operation: operation() }, { operation: a }]), { saved: 0, skipped: 2 });
  assert.deepEqual(await saveOperations([{ operation: operation(), allowDuplicate: true }]), { saved: 1, skipped: 0 });
  assert.equal(await db.operations.count(), 2);
});

test('bad batch rolls back all writes', async () => {
  const a = operation();
  await assert.rejects(saveOperations([{ operation: a }, { operation: { ...operation(), date: '2026-02-30' } }]));
  assert.equal(await db.operations.count(), 0);
});

test('records survive close and reopen, editing and deletion are persisted', async () => {
  const a = operation();
  await saveOperations([{ operation: a }]); db.close(); await db.open();
  assert.deepEqual(await db.operations.get(a.id), a);
  await updateOperation({ ...a, party: 'Исправлено' });
  assert.equal((await db.operations.get(a.id))?.party, 'Исправлено');
  await db.operations.delete(a.id);
  assert.equal(await db.operations.count(), 0);
});

test('restoring separate identical operations preserves their number and is idempotent', async () => {
  const a = operation(), b = operation();
  assert.deepEqual(await restoreOperations([a, b]), { saved: 2, skipped: 0 });
  assert.deepEqual(await restoreOperations([a, b]), { saved: 0, skipped: 2 });
  assert.equal(await db.operations.count(), 2);
});

test('JSON backup restores all fields into an empty database without overwriting later edits', async () => {
  const a = operation(), b = { ...operation(), type: 'withdrawal' as const, amountMinor: 200000 };
  await saveOperations([{ operation: a }, { operation: b }]);
  const json = encodeBackup(await db.operations.toArray());
  await db.operations.clear();
  assert.deepEqual(await restoreOperations(decodeBackup(json)), { saved: 2, skipped: 0 });
  assert.deepEqual(await db.operations.get(a.id), a);
  assert.deepEqual(await db.operations.get(b.id), b);
  await updateOperation({ ...a, party: 'Более поздняя правка' });
  assert.deepEqual(await restoreOperations(decodeBackup(json)), { saved: 0, skipped: 2 });
  assert.equal((await db.operations.get(a.id))?.party, 'Более поздняя правка');
});

test('editing into a duplicate requires explicit confirmation and preserves the earlier value on failure', async () => {
  const a = operation(), b = { ...operation(), time: '12:01' };
  await saveOperations([{ operation: a }, { operation: b }]);
  await assert.rejects(updateOperation({ ...b, time: '12:00' }), /Похожая операция/);
  assert.equal((await db.operations.get(b.id))?.time, '12:01');
  await updateOperation({ ...b, time: '12:00' }, true);
  assert.equal((await db.operations.get(b.id))?.time, '12:00');
  assert.equal(await db.operations.count(), 2);
});
