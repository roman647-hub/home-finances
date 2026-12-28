import { containsSecret, emptyDraft, parseAmount, validDate, type BankType, type Draft } from './domain.ts';

const months = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря';
const prefix = '(?:Оплата\\s+СБП|Оплата|Перевод|Поступление|Снятие|Списание)';
const startPattern = new RegExp(`(^|\\n|(?<=\\s))(${prefix})(?=\\s|\\d|$)`, 'giu');
const datePattern = new RegExp(`^[^\\d\\n]*?(\\d{1,2})\\s+(${months})(?:\\s+(\\d{4}))?[^\\n]*$`, 'iu');
const moneyToken = '([\\d\\s]+(?:[.,]\\d{1,2})?)\\s*(?:руб(?:лей|ля|ль)?\\.?|[рp₽])(?![\\p{L}\\d])';
const rejectPattern = /https?:\/\/|www\.|не\s+(?:выполнен[ао]?|проведен[ао]?|успешн[ао]?)|отмен[аеё]н[ао]?|отказ|отклонен[ао]?|недостаточно\s+средств|авторизаци|подтвердите|для\s+оплаты|оплатите|реклам|предлагаем/iu;

export interface ParseResult { drafts: Draft[]; skippedSecrets: number; skippedNonOperations: number }
function bankType(label: string): BankType {
  const key = label.toLocaleLowerCase('ru').replace(/\s+/g, ' ');
  return key === 'оплата сбп' ? 'sbp_payment' : key === 'перевод' ? 'transfer'
    : key === 'поступление' ? 'incoming' : key === 'снятие' ? 'withdrawal'
    : key === 'списание' ? 'debit' : 'payment';
}

// Only extracted fields leave the parser. Raw SMS never goes to storage/logs.
export function parseNotifications(input: string): ParseResult {
  if (input.length > 32_000) throw new Error('Текст SMS должен быть не длиннее 32 000 символов');
  const text = input.replace(/\r\n?/g, '\n').replace(/[\u00a0\u202f]/g, ' ');
  let dateGroup = 'Дата не видна на скриншоте';
  let groupNumber = 0;
  const chunks: { text: string; group: string }[] = [];
  let pending = '';
  const flush = () => { if (pending.trim()) chunks.push({ text: pending, group: dateGroup }); pending = ''; };
  for (const line of text.split('\n')) {
    const date = line.trim().match(datePattern);
    if (date) {
      flush(); groupNumber++;
      dateGroup = `${date[1]} ${date[2].toLocaleLowerCase('ru')}${date[3] ? ` ${date[3]}` : ' — укажите год'}`;
      if (chunks.some(c => c.group === dateGroup)) dateGroup += ` · группа ${groupNumber}`;
    } else if (!line.trim()) {
      flush();
    } else {
      pending += `${pending ? '\n' : ''}${line}`;
    }
  }
  flush();
  const drafts: Draft[] = [];
  let skippedSecrets = 0, skippedNonOperations = 0;
  for (const chunk of chunks) {
    // Even an unreadable amount starts a new SMS: never borrow the following mask.
    const starts = [...chunk.text.matchAll(startPattern)];
    const introduction = chunk.text.slice(0, starts[0]?.index ?? chunk.text.length);
    const unsafeIntroduction = containsSecret(introduction) || rejectPattern.test(introduction);
    for (let i = 0; i < starts.length; i++) {
      const match = starts[i];
      const raw = chunk.text.slice(match.index!, starts[i + 1]?.index ?? chunk.text.length).trimStart();
      if (containsSecret(raw) || containsSecret(introduction)) { skippedSecrets++; continue; }
      if (unsafeIntroduction || rejectPattern.test(raw)) { skippedNonOperations++; continue; }
      const rawLines = raw.split('\n');
      const unknownAt = rawLines.findIndex((line, n) => n > 0 && (
        /^(?:Возврат|Зачисление|Пополнение|Покупка|СМС|SMS|Уважаем|Уведомление)(?:\s|:)/iu.test(line.trim())
        || /^[\p{L}][^\n]*\d[.,\d\s]*\s*(?:р|руб|₽)[^\n]*(?:Карта|Сч[её]т)\s*[*∗•]/iu.test(line.trim())
      ));
      const candidate = unknownAt >= 0 ? rawLines.slice(0, unknownAt).join('\n') : raw;
      const block = candidate.replace(/\s+/g, ' ').trim();
      const draft = emptyDraft();
      draft.group = chunk.group;
      const fullDate = chunk.group.match(new RegExp(`^(\\d{1,2})\\s+(${months})\\s+(\\d{4})(?:$|\\s+·)`, 'iu'));
      if (fullDate) {
        const month = months.split('|').indexOf(fullDate[2].toLocaleLowerCase('ru')) + 1;
        const date = `${fullDate[3]}-${String(month).padStart(2,'0')}-${fullDate[1].padStart(2,'0')}`;
        if (validDate(date)) draft.date = date;
      }
      draft.bankType = bankType(match[2]);
      draft.type = draft.bankType === 'incoming' ? 'income' : draft.bankType === 'withdrawal' ? 'withdrawal' : 'expense';
      const amount = block.match(new RegExp(`^${prefix}\\s*${moneyToken}`, 'iu'));
      draft.amount = amount?.[1].replace(/\s/g, '') ?? '';
      const groupedAmount = amount?.[1].trim() ?? '';
      const validGrouping = !groupedAmount.includes(' ') || /^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(groupedAmount);
      if (!draft.amount || parseAmount(draft.amount) === null || !validGrouping) {
        draft.amount = ''; draft.warnings.push('Не удалось однозначно прочитать сумму');
      }
      const feeMarkers = [...block.matchAll(/комисси[яию]/giu)];
      if (feeMarkers.length) {
        const fees = [...block.matchAll(new RegExp(`комисси[яию]\\s*[:—-]?\\s*${moneyToken}`, 'giu'))];
        draft.feeAmount = fees.length === 1 ? fees[0][1].replace(/\s/g, '') : '';
        const validFee = /^(?:0(?:[.,]0{1,2})?)$/.test(draft.feeAmount) || parseAmount(draft.feeAmount) !== null;
        if (fees.length !== 1 || feeMarkers.length !== 1 || !validFee) {
          draft.feeAmount = ''; draft.warnings.push('Проверьте комиссию');
        }
      }
      const accounts = [...block.matchAll(/(?:[КK][аa][рp][тt][аa]|[СC]ч[еёe]т)\s*[*∗•]\s*(\d{4})(?!\d)/giu)];
      const account = accounts[0];
      draft.account = account ? `*${account[1]}` : '';
      if (account) draft.accountKind = /^[КK]/u.test(account[0]) ? 'card' : 'account';
      if (accounts.length !== 1) draft.warnings.push('Не удалось однозначно прочитать карту или счет');
      const balanceAt = block.search(/Баланс/iu);
      // A naked tail time without balance could be delivery time; do not guess.
      const time = balanceAt >= 0 ? block.slice(balanceAt).match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u) : null;
      draft.time = time ? `${time[1].padStart(2, '0')}:${time[2]}` : '';
      if (account && balanceAt > account.index!) {
        draft.party = block.slice(account.index! + account[0].length, balanceAt)
          .replace(new RegExp(`комисси[яию]\\s*[:—-]?\\s*${moneyToken}`, 'giu'), '')
          .replace(/^\s*(?:от|для|получатель\s*:)\s+/iu, '').trim();
      }
      if (draft.party.length > 160 || /(?:\bкод\b|\bпароль\b|https?:|[*∗•]\d{4})/iu.test(draft.party)) {
        draft.party = ''; draft.warnings.push('Проверьте контрагента');
      }
      if (!draft.party && draft.bankType !== 'debit') draft.warnings.push('Не удалось прочитать получателя или отправителя');
      if (balanceAt < 0 || !draft.time) draft.warnings.push('Сообщение неполное или время операции не подтверждено');
      if (unknownAt >= 0) {
        draft.warnings.push('Рядом найден неизвестный формат сообщения — проверьте границы');
      }
      draft.selected = draft.warnings.length === 0;
      drafts.push(draft);
    }
  }
  return { drafts, skippedSecrets, skippedNonOperations };
}
