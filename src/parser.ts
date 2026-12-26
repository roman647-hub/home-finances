import { containsSecret, emptyDraft, type Draft } from './domain.ts';

const monthNames = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря';
const datePattern = new RegExp(`(?:^|\\n)[^\\n\\d]*?(\\d{1,2})\\s+(${monthNames})(?:\\s+(\\d{4}))?[^\\n]*`, 'giu');

export interface ParseResult { drafts: Draft[]; skippedSecrets: number }

// Text is transient: only extracted, reviewed fields can reach the database.
export function parseNotifications(input: string): ParseResult {
  const text = input.replace(/\r/g, '').replace(/\u00a0/g, ' ');
  const dates = [...text.matchAll(datePattern)].map(m => ({
    index: m.index!, label: `${m[1]} ${m[2]}${m[3] ? ` ${m[3]}` : ' — укажите год'}`,
  }));
  const starts = [...text.matchAll(/(?:^|\n|(?<=\s))(Оплата|Поступление|Снятие)\s*(?=\d)/giu)];
  const drafts: Draft[] = [];
  let skippedSecrets = 0;
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].index!;
    const end = starts[i + 1]?.index ?? text.length;
    const followingDate = dates.find(d => d.index > start && d.index < end);
    const block = text.slice(start, followingDate?.index ?? end).replace(/\s+/g, ' ').trim();
    if (containsSecret(block)) { skippedSecrets++; continue; }
    const context = dates.filter(d => d.index < start).at(-1);
    const draft = emptyDraft();
    draft.group = context?.label ?? 'Дата не видна на скриншоте';
    draft.type = /^Поступление/i.test(block) ? 'income' : /^Снятие/i.test(block) ? 'withdrawal' : 'expense';
    const amount = block.match(/^(?:Оплата|Поступление|Снятие)\s*([\d\s]+(?:[.,]\d{1,2})?)\s*[рp₽]/iu);
    draft.amount = amount?.[1].replace(/\s/g, '') ?? '';
    // OCR may mix visually identical Latin/Cyrillic letters in bank keywords.
    // Normalize only the keyword match; do not guess account digits or party names.
    const account = block.match(/(?:[КK][аa][рp][тt][аa]|[СC]ч[еёe]т)\s*[*∗•]\s*(\d{4})(?!\d)/iu);
    draft.account = account ? `*${account[1]}` : '';
    const balanceAt = block.search(/Баланс/iu);
    if (account && balanceAt > account.index!) {
      draft.party = block.slice(account.index! + account[0].length, balanceAt)
        .replace(/^\s*от\s+/iu, '').trim();
    }
    // The first time within an SMS is the operation time. The later one may be delivery time.
    const timeText = balanceAt >= 0 ? block.slice(balanceAt) : block.slice(account ? account.index! + account[0].length : block.length);
    const time = timeText.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/u);
    draft.time = time ? `${time[1].padStart(2, '0')}:${time[2]}` : '';
    if (!draft.amount) draft.warnings.push('Не удалось прочитать сумму');
    if (!draft.account) draft.warnings.push('Не удалось прочитать карту или счет');
    if (!draft.party || balanceAt < 0 || !draft.time) draft.warnings.push('Сообщение неполное или обрезано — проверьте поля');
    draft.selected = draft.warnings.length === 0;
    drafts.push(draft);
  }
  return { drafts, skippedSecrets };
}
