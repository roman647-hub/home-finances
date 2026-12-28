import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNotifications } from '../src/parser.ts';
import { intakeStorageBlock, toOperation } from '../src/domain.ts';
import { parseShareForm, readShareRequest, ShareInbox, SHARE_TTL, MAX_TEXT, MAX_BODY_BYTES, validateImages } from '../src/share-intake.ts';

const sms = (prefix: string, extra = '') => `${prefix} 1 234,56 руб. ${extra}Счёт *9012 Тестовый получатель Баланс 8000р 09:11\n09:12`;
for (const [prefix, bankType] of [['Оплата СБП', 'sbp_payment'], ['Оплата', 'payment'], ['Перевод', 'transfer'], ['Поступление', 'incoming'], ['Снятие', 'withdrawal'], ['Списание', 'debit']]) {
  test(`bank format: ${prefix}, separate principal, fee, operation time`, () => {
    const [d] = parseNotifications(sms(prefix, 'Комиссия 12,34р ')).drafts;
    assert.equal(d.bankType, bankType);
    assert.equal(d.amount, '1234,56'); assert.equal(d.feeAmount, '12,34');
    assert.equal(d.accountKind, 'account'); assert.equal(d.account, '*9012');
    assert.equal(d.party, 'Тестовый получатель'); assert.equal(d.time, '09:11');
    assert.equal(d.date, '');
    assert.ok(intakeStorageBlock(d));
    assert.throws(() => toOperation({ ...d, date: '2026-12-27' }), /втором блоке/);
  });
}
test('case, RUB variants, newlines and absent vs explicit zero fee', () => {
  const [a] = parseNotifications('оПлАтА\n25.30₽\nКарта *1029\nТест Баланс 500р 7:05').drafts;
  assert.equal(a.amount, '25.30'); assert.equal(a.time, '07:05'); assert.equal(a.accountKind, 'card');
  assert.equal(a.feeAmount, undefined);
  assert.equal(intakeStorageBlock(a), null);
  assert.equal(parseNotifications(sms('Перевод', 'комиссия 0р ')).drafts[0].feeAmount, '0');
});
test('unreadable principal cannot use balance or next SMS; unsupported boundary is flagged', () => {
  const parsed = parseNotifications(`Оплата I2,OOр Карта*9012 Тест\n${sms('Перевод')}`);
  assert.equal(parsed.drafts.length, 2);
  assert.equal(parsed.drafts[0].amount, ''); assert.equal(parsed.drafts[0].selected, false);
  assert.equal(parsed.drafts[0].time, '');
  const clipped = parseNotifications('Оплата 50р Карта*9012 Тест\nВозврат 100р Счет*1029 Тест Баланс 500р 12:00').drafts[0];
  assert.equal(clipped.selected, false); assert.equal(clipped.time, ''); assert.equal(clipped.party, '');
});
test('debit without counterparty is a valid parsed fact, not fabricated or saveable as v1 payment', () => {
  const [d] = parseNotifications('Списание 90р Счет*9012 Баланс 800р 12:00').drafts;
  assert.equal(d.party, ''); assert.equal(d.bankType, 'debit'); assert.equal(d.selected, true);
  assert.ok(intakeStorageBlock(d));
});
test('ambiguous fee and account, missing body time stay unselected', () => {
  for (const value of [sms('Перевод', 'Комиссия Xр '), sms('Перевод', 'Комиссия 1р Комиссия 2р '), 'Оплата 50р Карта*9012 Тест 12:00', 'Оплата 50р Карта*9012 Счет*1029 Тест Баланс 500р 12:00']) {
    assert.equal(parseNotifications(value).drafts[0].selected, false);
  }
});
test('secrets, auth, links, requests, failed operations and advertisements are excluded', () => {
  for (const extra of ['Код подтверждения 123456', 'Не сообщайте никому', 'Авторизация', 'не выполнена', 'отклонена', 'недостаточно средств', 'https://example.invalid/pay', 'Оплатите по ссылке', 'Реклама']) {
    assert.equal(parseNotifications(`${sms('Оплата')} ${extra}`).drafts.length, 0, extra);
  }
  assert.equal(parseNotifications(`Код: 123456\n${sms('Оплата')}`).drafts.length, 0);
});
test('date groups never guess a full date; text size is bounded', () => {
  const result = parseNotifications(`${sms('Оплата')}\nпонедельник, 1 января 2024\n${sms('Снятие')}`);
  assert.equal(result.drafts[0].group, 'Дата не видна на скриншоте');
  assert.equal(result.drafts[1].group, '1 января 2024');
  assert.equal(result.drafts[0].date, '');
  assert.equal(result.drafts[1].date, '2024-01-01');
  assert.equal(parseNotifications(`1 января\n${sms('Оплата')}`).drafts[0].date, '');
  assert.equal(parseNotifications(`31 февраля 2026\n${sms('Оплата')}`).drafts[0].date, '');
  assert.equal(parseNotifications(sms('Оплата')).drafts[0].date, '');
  assert.throws(() => parseNotifications('x'.repeat(MAX_TEXT + 1)));
});

test('text share uses text first; title/url fallbacks only contain actual SMS, no browsing', () => {
  const form = new FormData(); form.set('text', sms('Оплата')); form.set('title', 'ВТБ');
  form.set('url', 'https://example.invalid/');
  assert.equal(parseShareForm(form).text, sms('Оплата'));
  form.delete('text'); assert.throws(() => parseShareForm(form));
  form.set('title', sms('Оплата')); assert.equal(parseShareForm(form).text, sms('Оплата'));
});
test('shared image limits, unexpected fields and duplicate scalar fields fail closed', () => {
  const form = new FormData(); form.set('text', sms('Оплата'));
  form.append('text', 'duplicate'); assert.throws(() => parseShareForm(form));
  form.delete('text'); form.set('text', 'x'.repeat(MAX_TEXT + 1)); assert.throws(() => parseShareForm(form));
  form.set('text', 'test'); form.set('unknown', 'value'); assert.throws(() => parseShareForm(form));
  const image = new File(['image'], 'synthetic.png', { type: 'image/png' });
  validateImages([image]); assert.throws(() => validateImages([image, image, image, image]));
  assert.throws(() => validateImages([new File(['x'], 'not-image.html', { type: 'text/html' })]));
  assert.throws(() => validateImages([new File([], 'empty.png', { type: 'image/png' })]));
  const big = new File([new Uint8Array(16 * 1024 * 1024)], 'synthetic.png', { type: 'image/png' });
  assert.throws(() => validateImages([big, big]));
});
test('multipart request is parsed locally; wrong encoding, length and truncated bodies fail', async () => {
  const form = new FormData(); form.set('text', sms('Оплата'));
  const value = await readShareRequest(new Request('https://example.invalid/receive-share', { method: 'POST', body: form }));
  assert.equal(value.text.replace(/\r\n/g, '\n'), sms('Оплата'));
  await assert.rejects(() => readShareRequest(new Request('https://example.invalid', { method: 'POST', body: 'sms' })));
  await assert.rejects(() => readShareRequest(new Request('https://example.invalid', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=a', 'content-length': String(MAX_BODY_BYTES + 1) }, body: 'x' })));
  await assert.rejects(() => readShareRequest(new Request('https://example.invalid', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=a' }, body: 'invalid' })));
});
test('RAM inbox: distinct deliveries, ownership, acknowledgements, expiration and capacity', () => {
  let time = 0;
  const inbox = new ShareInbox(() => time), payload = { text: sms('Оплата'), files: [] };
  const id = inbox.put(payload), other = inbox.put({ text: sms('Снятие'), files: [] });
  assert.equal(inbox.take(id, 'client-a'), payload);
  assert.equal(inbox.take(id, 'client-b'), null);
  inbox.ack(id, 'client-b'); assert.equal(inbox.take(id, 'client-a'), payload);
  inbox.ack(id, 'client-a'); assert.equal(inbox.take(id, 'client-a'), null);
  assert.notEqual(other, id);
  time += SHARE_TTL + 1; assert.equal(inbox.take(other, 'client-a'), null);
  for (let i = 0; i < 4; i++) inbox.put(payload);
  assert.throws(() => inbox.put(payload));
});

test('Chrome multipart boundary is case sensitive and must survive buffering', async () => {
  const boundary = '----WebKitFormBoundaryAbCdEf123';
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\n${sms('Оплата')}\r\n--${boundary}--\r\n`;
  const payload = await readShareRequest(new Request('https://example.invalid/receive-share', {
    method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body,
  }));
  assert.equal(payload.text.replace(/\r\n/g, '\n'), sms('Оплата'));
});
