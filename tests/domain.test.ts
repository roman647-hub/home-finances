import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNotifications } from '../src/parser.ts';
import { parseAmount, validDate, validateDraft, fingerprint, toOperation, emptyDraft, containsSecret } from '../src/domain.ts';
import { encodeBackup, decodeBackup, planRestore } from '../src/backup.ts';

const sample = `Оплата 124,35р Карта*1234
Магазин А Баланс 9000,00р 19:38
19:38
пятница, 18 декабря
Оплата 310р Карта*1234
APTEKA TEST Баланс
8690,00р 09:13
09:13
Оплата 175р Карта*1234 Test
day Баланс 8515,00р 09:21
09:22
Поступление 50000р
Счет*5678 от Тестовый отправитель Баланс
58515,00р 10:55
10:55
Оплата 40р Карта*4321`;

test('one screenshot: multiple SMS, separate date contexts, operation vs delivery time, clipped tail', () => {
  const { drafts } = parseNotifications(sample);
  assert.equal(drafts.length, 5);
  assert.equal(drafts[0].group, 'Дата не видна на скриншоте');
  assert.equal(drafts[1].group, '18 декабря — укажите год');
  assert.ok(drafts.every(d => d.date === ''));
  assert.equal(drafts[1].amount, '310');
  assert.equal(drafts[1].party, 'APTEKA TEST');
  assert.equal(drafts[2].party, 'Test day');
  assert.equal(drafts[2].time, '09:21');
  assert.equal(drafts[3].amount, '50000');
  assert.equal(drafts[3].party, 'Тестовый отправитель');
  assert.equal(drafts[3].type, 'income');
  assert.equal(drafts[4].selected, false);
  assert.ok(drafts[4].warnings.length);
});

test('amounts are integer kopecks, with no floating point rounding', () => {
  assert.equal(parseAmount('1 234,56'), 123456);
  assert.equal(parseAmount('98.76'), 9876);
  assert.equal(parseAmount('50000'), 5000000);
  for (const text of ['0', '-1', 'Infinity', '12,345', '12.3.4', '9999999999999']) assert.equal(parseAmount(text), null);
});

test('a decimal amount is not interpreted as operation time', () => {
  const { drafts } = parseNotifications('Оплата 12.30р Карта*1234 Тест Баланс 10р 15:10');
  assert.equal(drafts[0].time, '15:10');
});

test('dates must exist; missing date or full account number prevents confirmation', () => {
  assert.equal(validDate('2026-02-29'), false);
  assert.equal(validDate('2024-02-29'), true);
  assert.equal(validDate('2026-13-01'), false);
  const d = parseNotifications(sample).drafts[0];
  assert.ok(validateDraft(d).some(e => /дату/.test(e)));
  d.date = '2026-12-17';
  assert.deepEqual(validateDraft(d), []);
  d.account = '1234567890123456';
  assert.ok(validateDraft(d).some(e => /Маска/.test(e)));
});

test('confirmation codes are excluded, and cannot be inserted as a party', () => {
  const result = parseNotifications('Оплата 100р Карта*1234 Тест Баланс 200р 12:00 Код подтверждения 123456');
  assert.equal(result.drafts.length, 0);
  assert.equal(result.skippedSecrets, 1);
  assert.equal(containsSecret('Код: 123456'), true);
  const d = { ...emptyDraft(), party: 'Пароль для входа: 123456' };
  assert.ok(validateDraft(d).some(e => /кодом/.test(e)));
});

function operation() {
  return toOperation({ ...emptyDraft(), date: '2026-12-18', time: '09:13', amount: '310', party: 'Тест магазин', account: '*1234' });
}

test('fingerprints ignore IDs, capitalization and repeated spaces, but preserve distinct operations', () => {
  const a = operation();
  assert.equal(fingerprint(a), fingerprint({ ...a, id: 'another-id', party: ' ТЕСТ   МАГАЗИН ' }));
  assert.notEqual(fingerprint(a), fingerprint({ ...a, time: '09:14' }));
  assert.notEqual(fingerprint(a), fingerprint({ ...a, account: '*5678' }));
});

test('JSON backup round trip, strict validation, allowlisted fields', () => {
  const a = operation();
  assert.deepEqual(decodeBackup(encodeBackup([a])), [a]);
  assert.throws(() => decodeBackup('{bad json'));
  assert.throws(() => decodeBackup(JSON.stringify({ format: 'home-finances', version: 99, operations: [] })));
  for (const bad of [{ ...a, date: '2026-02-30' }, { ...a, amountMinor: 0.1 }, { ...a, currency: 'USD' }, { ...a, party: 'Код: 123456' }]) {
    assert.throws(() => decodeBackup(encodeBackup([bad as typeof a])));
  }
  const extra = { ...a, rawText: 'not imported', image: 'not imported' };
  assert.deepEqual(decodeBackup(encodeBackup([extra])), [a]);
  assert.throws(() => decodeBackup(encodeBackup([a, a])));
});

test('restoring intentional equal operations preserves both; repeated restore skips both', () => {
  const a = operation(), b = { ...a, id: crypto.randomUUID() };
  assert.deepEqual(planRestore([a, b], []), { additions: [a, b], skipped: 0 });
  assert.deepEqual(planRestore([a, b], [a, b]), { additions: [], skipped: 2 });
  assert.deepEqual(planRestore([a, b], [b]), { additions: [a], skipped: 1 });
  const equivalent = { ...a, id: crypto.randomUUID() };
  assert.deepEqual(planRestore([a, b], [equivalent]), { additions: [b], skipped: 1 });
});

test('withdrawal is a distinct operation, not swallowed into the preceding payment', () => {
  const { drafts } = parseNotifications(`Оплата 100р Карта*1234 Магазин Баланс 900р 12:39 12:40
Снятие 2000р Карта *5678 Банкомат Баланс 1000р 13:21 13:22
Добавлена закладка для непрочитанных сообщений
Оплата 325р Карта*1234 Магазин Б Баланс 675р 18:21
пятница, 25 декабря
Оплата 225р Kapta*5678 Магазин В Баланс 450р 11:00`);
  assert.equal(drafts.length, 4);
  assert.equal(drafts[0].time, '12:39');
  assert.equal(drafts[1].type, 'withdrawal');
  assert.equal(drafts[1].amount, '2000');
  assert.equal(drafts[1].party, 'Банкомат');
  assert.equal(drafts[1].time, '13:21');
  assert.equal(drafts[1].group, 'Дата не видна на скриншоте');
  assert.equal(drafts[3].group, '25 декабря — укажите год');
  assert.equal(drafts[3].account, '*5678');
  const op = toOperation({ ...drafts[1], date: '2026-12-24' });
  assert.deepEqual(decodeBackup(encodeBackup([op])), [op]);
});
