export type OperationType = 'expense' | 'income' | 'withdrawal';
// Transient bank facts; the stage 1 stored Operation and JSON v1 stay unchanged.
export type BankType = 'payment' | 'sbp_payment' | 'transfer' | 'incoming' | 'withdrawal' | 'debit';
export const bankLabels: Record<BankType, string> = {
  payment: 'Оплата', sbp_payment: 'Оплата СБП', transfer: 'Перевод',
  incoming: 'Поступление', withdrawal: 'Снятие наличных', debit: 'Списание',
};
export const operationLabels: Record<OperationType, string> = {
  expense: 'Оплата', income: 'Поступление', withdrawal: 'Снятие наличных',
};
export interface Operation {
  id: string;
  date: string;
  time: string;
  type: OperationType;
  amountMinor: number;
  currency: 'RUB';
  party: string;
  account: string;
  createdAt: string;
  updatedAt: string;
}
export interface Draft {
  id: string;
  date: string;
  time: string;
  type: OperationType;
  amount: string;
  party: string;
  account: string;
  group: string;
  selected: boolean;
  allowDuplicate: boolean;
  warnings: string[];
  bankType?: BankType;
  feeAmount?: string;
  accountKind?: 'card' | 'account';
  deliveryId?: string;
  inputSource?: 'manual' | 'text' | 'ocr' | 'share_text' | 'share_image';
}

export const containsSecret = (text: string) =>
  /(?:код|парол[ья]|code|password|otp)\s*(?:для|из|на|подтверждени[яе]|входа|операции|[:—\-]|\d)|(?:никому|не\s+сообщайте)|подтвердите.*\d{4,8}|\b\d{4,8}\s*[-—:]?\s*(?:код|пароль|code|otp)/iu.test(text);

export function parseAmount(text: string): number | null {
  const clean = text.replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  const value = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function validateDraft(draft: Draft): string[] {
  const errors: string[] = [];
  if (!Object.hasOwn(operationLabels, draft.type)) errors.push('Проверьте тип операции');
  if (!validDate(draft.date)) errors.push('Укажите полную дату');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) errors.push('Укажите время');
  if (parseAmount(draft.amount) === null) errors.push('Проверьте сумму');
  if (!draft.party.trim() || draft.party.trim().length > 160) errors.push('Проверьте получателя / отправителя');
  if (!/^\*\d{4}$/.test(draft.account)) errors.push('Маска должна иметь вид *1234');
  if (containsSecret(draft.party)) errors.push('Текст с кодом или паролем сохранять нельзя');
  const blocked = intakeStorageBlock(draft);
  if (blocked) errors.push(blocked);
  return errors;
}

export function intakeStorageBlock(draft: Draft): string | null {
  if (draft.feeAmount !== undefined || (draft.bankType && !['payment', 'incoming', 'withdrawal'].includes(draft.bankType))) {
    return 'Этот формат доступен для проверки. Сохранение без потери типа и комиссии будет включено во втором блоке';
  }
  return null;
}

export function toOperation(draft: Draft, existing?: Operation): Operation {
  const errors = validateDraft(draft);
  if (errors.length) throw new Error(errors.join('. '));
  const now = new Date().toISOString();
  return {
    id: existing?.id ?? crypto.randomUUID(), date: draft.date, time: draft.time,
    type: draft.type, amountMinor: parseAmount(draft.amount)!, currency: 'RUB',
    party: draft.party.trim(), account: draft.account,
    createdAt: existing?.createdAt ?? now, updatedAt: now,
  };
}

export function fromOperation(op: Operation): Draft {
  return {
    id: op.id, date: op.date, time: op.time, type: op.type,
    amount: (op.amountMinor / 100).toFixed(2).replace('.', ','),
    party: op.party, account: op.account, group: '', selected: true,
    allowDuplicate: false, warnings: [],
  };
}

export function fingerprint(op: Operation) {
  return JSON.stringify([op.date, op.time, op.type, op.amountMinor, op.currency,
    op.account, op.party.normalize('NFKC').toLocaleLowerCase('ru').replace(/\s+/g, ' ').trim()]);
}

export const money = (minor: number) => new Intl.NumberFormat('ru-RU', {
  style: 'currency', currency: 'RUB', maximumFractionDigits: 2,
}).format(minor / 100);

export function emptyDraft(): Draft {
  return { id: crypto.randomUUID(), date: '', time: '', type: 'expense', amount: '',
    party: '', account: '', group: 'Вручную', selected: true, allowDuplicate: false, warnings: [] };
}
