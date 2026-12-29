import { containsSecret, parseAmount, validDate, type BankType, type Draft, type Operation } from '../domain.ts';

export const DATA_REVISION = 2;
export const CATALOG_REVISION = 2;
export const categories = {
  E01: 'ЖКХ и связь', E02: 'Автомобиль и транспорт', E03: 'Налоги', E04: 'Продукты',
  E05: 'Здоровье', E06: 'Семья', E07: 'Личные расходы и подарки',
  E08: 'Досуг и образование', E09: 'Путешествия — транспорт', E10: 'Дом и ремонт', E11: 'Дом и развитие',
  E12: 'Путешествия — проживание', E13: 'Путешествия — досуг', E14: 'Путешествия — прочее',
} as const;
export type ExpenseCategory = keyof typeof categories;
export type Direction = 'in' | 'out' | 'unknown';
export type AccountKind = 'card' | 'account' | 'unknown';
// Old values remain lossless until the owner explicitly reclassifies them.
export type Priority = 'mandatory' | 'additional' | 'priority' | 'basic' | 'nonessential' | 'unknown' | 'not_applicable';
export type SavingsPurpose = 'investment' | 'pension' | 'insurance' | 'unknown';
export type FundScope = 'fnb' | 'cushion' | 'other' | 'unknown';
export type ReservePurpose = 'personal' | 'living' | 'repair' | 'other' | 'unknown';
export type Regularity = 'recurring' | 'one_off' | 'unknown' | 'not_applicable';
export type Personal = 'yes' | 'no' | 'unknown' | 'not_applicable';
export type EconomicType = 'expense' | 'salary' | 'internal_transfer' | 'savings' | 'capital_return' | 'purchase_refund';
export const economicLabels: Record<EconomicType, string> = {
  expense: 'Расход', salary: 'Зарплата', internal_transfer: 'Внутренний перевод',
  savings: 'Накопления', capital_return: 'Возврат капитала', purchase_refund: 'Возврат покупки',
};
export type InputSource = 'legacy' | 'manual' | 'text' | 'ocr' | 'share_text' | 'share_image' | 'backup';
export type Origin = 'migration' | 'manual' | 'rule' | 'restore';
export interface Versioned { id: string; revision: number; createdAt: string; updatedAt: string }
export interface BankOperation extends Versioned {
  date: string; time: string; bankType: BankType; amountMinor: number; currency: 'RUB';
  party: string | null; accountMask: string; accountKind: AccountKind; feeMinor: number | null;
  direction: Direction; quality: 'parsed' | 'reviewed' | 'legacy'; inputSource: InputSource; autoSaved: boolean;
}
export interface FundingSource { state: 'known' | 'unknown' | 'not_applicable'; id: string | null; label: string }
export interface Decision {
  categoryRevision?: 1 | 2; savingsPurpose?: SavingsPurpose; reservePurpose?: ReservePurpose;
  economicType?: EconomicType | null; categoryId?: ExpenseCategory | 'SALARY' | null;
  priority?: Priority; regularity?: Regularity; personal?: Personal; fundingSource?: FundingSource;
  direction?: Direction; fromAccountId?: string | null; toAccountId?: string | null;
  object?: string; purpose?: string; comment?: string;
}
export interface Allocation extends Versioned {
  categoryRevision?: 1 | 2; savingsPurpose?: SavingsPurpose; reservePurpose?: ReservePurpose;
  eventId: string; component: 'principal' | 'fee'; amountMinor: number; currency: 'RUB';
  classificationStatus: 'confirmed' | 'pending'; economicType: EconomicType | null;
  categoryId: ExpenseCategory | 'SALARY' | null; priority: Priority; regularity: Regularity;
  personal: Personal; fundingSource: FundingSource; direction: Direction;
  fromAccountId: string | null; toAccountId: string | null; object: string; purpose: string; comment: string;
  decisionOrigin: Origin; ruleId: string | null; ruleVersion: number | null;
}
export interface FundingSnapshot {
 version:1;confirmedAt:string;fromAccountId:string;toAccountId:string;fromRevision:number;toRevision:number;fromRole:Exclude<DirectoryEntry['role'],'unknown'>;fromScope:'fnb';toRole:'current';purpose:ReservePurpose;parts:{allocationId:string;amountMinor:number}[];
}
export interface AccountingEvent extends Versioned {
  funding?:FundingSnapshot;
  bankOperationId: string; factRevision: number; mode: 'direct' | 'allocated_transfer' | 'terminal_payments' | 'cash_pending';
  status: 'pending' | 'partial' | 'confirmed'; decisionOrigin: Origin; ruleId: string | null; ruleVersion: number | null;
}
// Explicit confirmed ownership links. A transfer with allocationId points to a duplicate fee; null identifies the main paired movement.
export interface AccountingLink extends Versioned {
  kind: 'transfer' | 'terminal_payment' | 'refund'; fromOperationId: string; toOperationId: string;
  allocationId: string | null; amountMinor: number; fromFactRevision: number; toFactRevision: number;
  confirmed: boolean;
}
export interface DirectoryEntry extends Versioned {
  fundScope?: FundScope;
  kind: 'account' | 'party_alias'; label: string; enabled: boolean; confirmed: boolean;
  accountMask: string | null; accountKind: AccountKind; owner: 'own' | 'external' | 'unknown';
  role: 'reserve' | 'current' | 'investment' | 'other' | 'unknown'; linkedAccountId: string | null;
  alias: string; canonicalParty: string;
}
export interface RuleConditions {
  party?: string; bankType?: BankType; accountId?: string; accountMask?: string;
  accountKind?: AccountKind; amountMinor?: number; excludeAmountMinor?: number;
}
export interface RuleAction { principal: { amountMinor: number | null; decision: Decision; allocationId?: string }[]; fee?: Decision }
export interface ClassificationRule {
  id: string; version: number; name: string; enabled: boolean; confirmed: boolean;
  conditions: RuleConditions; action: RuleAction; createdAt: string; updatedAt: string;
}
export interface FactMatch {
  date: string; time: string; bankType: BankType; amountMinor: number; currency: 'RUB';
  party: string | null; accountMask: string; accountKind: AccountKind; feeMinor: number | null;
}
export interface Tombstone {
  id: string; entityType: 'bankOperation' | 'event' | 'allocation' | 'link' | 'rule' | 'directory';
  entityId: string; revision: number; deletedAt: string; factMatch: FactMatch | null;
}
export interface LegacyChange { id: string; kind: 'added' | 'changed' | 'deleted'; before: Operation | null; after: Operation | null }
export interface FinanceGraph {
  bankOperations: BankOperation[]; accountingEvents: AccountingEvent[]; allocations: Allocation[];
  accountingLinks: AccountingLink[]; localDirectory: DirectoryEntry[]; rules: ClassificationRule[]; tombstones: Tombstone[];
}
export const emptyGraph = (): FinanceGraph => ({ bankOperations: [], accountingEvents: [], allocations: [], accountingLinks: [], localDirectory: [], rules: [], tombstones: [] });
export const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase('ru').replace(/\s+/gu, ' ').trim();
export const legacyTravel = (d: Decision) => d.categoryId === 'E09' && d.categoryRevision !== 2;
export const categoryLabel = (d: Decision) => legacyTravel(d) ? 'Путешествия — прежняя общая статья, уточнить' : d.categoryId === 'SALARY' ? 'Зарплата' : d.categoryId ? categories[d.categoryId] : '';
export const businessPriority = (p: Priority) => ['priority','basic','nonessential'].includes(p) ? 'unknown' : p;
export function decisionMetadata(d: Decision): Pick<Decision,'categoryRevision'|'savingsPurpose'|'reservePurpose'> {
  return {...(d.categoryRevision !== undefined ? {categoryRevision:d.categoryRevision} : {}),
    ...(d.savingsPurpose !== undefined ? {savingsPurpose:d.savingsPurpose} : {}),
    ...(d.reservePurpose !== undefined ? {reservePurpose:d.reservePurpose} : {})};
}
export function validateDecisionMetadata(d: Decision): string[] {
  const errors:string[]=[];
  if(d.categoryRevision!==undefined&&![1,2].includes(d.categoryRevision))errors.push('Неизвестная ревизия статьи');
  if(d.categoryRevision===1&&['E12','E13','E14'].includes(d.categoryId??''))errors.push('Новая статья требует ревизии каталога 2');
  if(d.savingsPurpose!==undefined&&(!['investment','pension','insurance','unknown'].includes(d.savingsPurpose)||d.economicType!=='savings'))errors.push('Назначение накоплений применимо только к накоплениям');
  if(d.reservePurpose!==undefined&&(!['personal','living','repair','other','unknown'].includes(d.reservePurpose)||d.economicType!=='internal_transfer'))errors.push('Назначение ФНБ применимо только к переводу');
  return errors;
}
export const timestamp = () => new Date().toISOString();
export const stamp = (id: string = crypto.randomUUID()): Versioned => { const t = timestamp(); return { id, revision: 1, createdAt: t, updatedAt: t }; };
export const unknownFunding = (): FundingSource => ({ state: 'unknown', id: null, label: '' });
export const naFunding = (): FundingSource => ({ state: 'not_applicable', id: null, label: '' });
export const validMinor = (n: unknown, zero = false): n is number => Number.isSafeInteger(n) && (n as number) >= (zero ? 0 : 1) && (n as number) <= 99_999_999_999_999;
export function textErrors(value: string, label: string, limit = 160) {
  return value.length > limit || containsSecret(value) || /https?:\/\/|data:|[\u0000-\u0008]/iu.test(value) ? [`Проверьте поле «${label}»: длина или запрещенный текст`] : [];
}
export function bankDirection(type: BankType): Direction { return type === 'incoming' ? 'in' : type === 'transfer' ? 'unknown' : 'out'; }
export function bankFromLegacy(op: Operation): BankOperation {
  const bankType = op.type === 'income' ? 'incoming' : op.type === 'withdrawal' ? 'withdrawal' : 'payment';
  return { id: op.id, revision: 1, date: op.date, time: op.time, bankType, amountMinor: op.amountMinor,
    currency: op.currency, party: op.party, accountMask: op.account, accountKind: 'unknown', feeMinor: null,
    direction: bankDirection(bankType), quality: 'legacy', inputSource: 'legacy', autoSaved: false,
    createdAt: op.createdAt, updatedAt: op.updatedAt };
}
export function bankFromDraft(d: Draft, source: InputSource, existing?: BankOperation): BankOperation {
  const type = d.bankType ?? (d.type === 'income' ? 'incoming' : d.type === 'withdrawal' ? 'withdrawal' : 'payment');
  const fee = d.feeAmount === undefined ? null : /^0(?:[.,]0{1,2})?$/.test(d.feeAmount) ? 0 : parseAmount(d.feeAmount);
  if (d.feeAmount !== undefined && fee === null) throw new Error('Проверьте комиссию');
  const op: BankOperation = { ...stamp(existing?.id), date: d.date, time: d.time, bankType: type,
    amountMinor: parseAmount(d.amount) ?? 0, currency: 'RUB', party: d.party.trim() || null,
    accountMask: d.account, accountKind: d.accountKind ?? existing?.accountKind ?? 'unknown', feeMinor: fee,
    direction: bankDirection(type), quality: 'reviewed', inputSource: source, autoSaved: false };
  if (existing) { op.revision = existing.revision + 1; op.createdAt = existing.createdAt; }
  const errors = validateBank(op); if (errors.length) throw new Error(errors.join('. '));
  return op;
}
export function draftFromBank(op: BankOperation): Draft {
  return { id: op.id, date: op.date, time: op.time, type: op.bankType === 'incoming' ? 'income' : op.bankType === 'withdrawal' ? 'withdrawal' : 'expense',
    bankType: op.bankType, amount: (op.amountMinor / 100).toFixed(2).replace('.', ','), party: op.party ?? '', account: op.accountMask,
    ...(op.accountKind === 'unknown' ? {} : { accountKind: op.accountKind }),
    ...(op.feeMinor === null ? {} : { feeAmount: (op.feeMinor / 100).toFixed(2).replace('.', ',') }),
    group: '', selected: true, allowDuplicate: false, warnings: [] };
}
export function validateBank(op: BankOperation): string[] {
  const errors: string[] = [];
  if (!validDate(op.date)) errors.push('Укажите полную дату');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(op.time)) errors.push('Укажите время операции');
  if (!['payment','sbp_payment','transfer','incoming','withdrawal','debit'].includes(op.bankType)) errors.push('Укажите банковский тип');
  if (!validMinor(op.amountMinor) || op.currency !== 'RUB') errors.push('Проверьте сумму и валюту');
  if (op.feeMinor !== null && !validMinor(op.feeMinor, true)) errors.push('Проверьте комиссию');
  if (!/^\*\d{4}$/.test(op.accountMask) || !['card','account','unknown'].includes(op.accountKind)) errors.push('Укажите маску карты или счета');
  if (op.party !== null) errors.push(...textErrors(op.party, 'Контрагент'));
  if (!op.party?.trim() && !['debit','withdrawal','transfer'].includes(op.bankType)) errors.push('Укажите получателя / отправителя');
  if (!['in','out','unknown'].includes(op.direction) || (bankDirection(op.bankType) !== 'unknown' && op.direction !== bankDirection(op.bankType))) errors.push('Проверьте направление банковского факта');
  return errors;
}
export function factMatch(op: BankOperation): FactMatch {
  return { date: op.date, time: op.time, bankType: op.bankType, amountMinor: op.amountMinor, currency: op.currency,
    party: op.party, accountMask: op.accountMask, accountKind: op.accountKind, feeMinor: op.feeMinor };
}
export function factFingerprint(op: FactMatch) { return JSON.stringify([op.date,op.time,op.bankType,op.amountMinor,op.currency,op.accountMask,op.accountKind,normalize(op.party ?? ''),op.feeMinor]); }
export function possibleDuplicate(a: FactMatch, b: FactMatch) {
  // OCR and different notification channels may spell the party/type differently.
  // Such a match requires review; it is never an automatic merge.
  const compatibleType = a.bankType === b.bankType || bankDirection(a.bankType) === 'unknown' ||
    bankDirection(b.bankType) === 'unknown' || bankDirection(a.bankType) === bankDirection(b.bankType);
  return a.date === b.date && a.time === b.time && compatibleType && a.amountMinor === b.amountMinor &&
    a.currency === b.currency && a.accountMask === b.accountMask &&
    (a.accountKind === b.accountKind || a.accountKind === 'unknown' || b.accountKind === 'unknown');
}
export function allocationFromDecision(eventId: string, amountMinor: number, component: Allocation['component'], d: Decision = {}, origin: Origin = 'manual'): Allocation {
  const type = d.economicType ?? null;
  const expense = type === 'expense' || type === 'purchase_refund';
  return { ...stamp(), ...decisionMetadata(d), eventId, amountMinor, currency: 'RUB', component,
    economicType: type, classificationStatus: type ? 'confirmed' : 'pending', categoryId: d.categoryId ?? (type === 'salary' ? 'SALARY' : null),
    priority: expense || !type ? d.priority ?? 'unknown' : 'not_applicable',
    regularity: expense || !type ? d.regularity ?? 'unknown' : 'not_applicable',
    personal: expense || !type ? d.personal ?? 'unknown' : 'not_applicable',
    fundingSource: structuredClone(d.fundingSource ?? (expense || !type ? unknownFunding() : naFunding())),
    direction: d.direction ?? 'unknown', fromAccountId: d.fromAccountId ?? null, toAccountId: d.toAccountId ?? null,
    object: d.object ?? '', purpose: d.purpose ?? '', comment: d.comment ?? '', decisionOrigin: origin, ruleId: null, ruleVersion: null };
}
export function analyticsStatus(a: Allocation): 'complete' | 'incomplete' | 'not_applicable' {
  if (a.classificationStatus === 'pending') return 'incomplete';
  if (!['expense','purchase_refund'].includes(a.economicType!)) return 'not_applicable';
  return legacyTravel(a) || [businessPriority(a.priority),a.regularity,a.personal].includes('unknown') ? 'incomplete' : 'complete';
}
export function validateAllocation(a: Allocation): string[] {
  const errors: string[] = validateDecisionMetadata(a);
  if (!validMinor(a.amountMinor) || a.currency !== 'RUB') errors.push('Некорректная сумма составляющей');
  const expense = a.economicType === 'expense' || a.economicType === 'purchase_refund';
  if (a.classificationStatus === 'confirmed' && !a.economicType) errors.push('Нужно экономическое назначение');
  if (a.classificationStatus === 'pending' && (a.economicType !== null || a.categoryId !== null)) errors.push('Ожидание не должно содержать подтвержденную статью');
  if (expense && (!a.categoryId || !Object.hasOwn(categories,a.categoryId))) errors.push('Выберите статью расхода');
  if (a.economicType === 'salary' && a.categoryId !== 'SALARY') errors.push('Единственная статья дохода — зарплата');
  if (a.economicType && !expense && a.economicType !== 'salary' && a.categoryId !== null) errors.push('Статья неприменима');
  if (!['mandatory','additional','priority','basic','nonessential','unknown','not_applicable'].includes(a.priority) || !['recurring','one_off','unknown','not_applicable'].includes(a.regularity) || !['yes','no','unknown','not_applicable'].includes(a.personal)) errors.push('Некорректные аналитические признаки');
  if (expense && [a.priority,a.regularity,a.personal].includes('not_applicable')) errors.push('У расхода признак не может быть неприменимым');
  if (!a.economicType && [a.priority,a.regularity,a.personal].some(v => v !== 'unknown')) errors.push('У ожидающей части признаки неизвестны');
  if (a.economicType && !expense && [a.priority,a.regularity,a.personal].some(v => v !== 'not_applicable')) errors.push('У нерасходного типа признаки неприменимы');
  const f = a.fundingSource;
  if (!['known','unknown','not_applicable'].includes(f.state) || (f.state === 'known' && !f.id && !f.label.trim()) || (f.state !== 'known' && (f.id !== null || f.label !== ''))) errors.push('Проверьте источник средств');
  if ((expense && f.state === 'not_applicable') || (!a.economicType && f.state !== 'unknown') || (a.economicType && !expense && f.state !== 'not_applicable')) errors.push('Проверьте применимость источника средств');
  if (!['in','out','unknown'].includes(a.direction)) errors.push('Проверьте направление');
  if (a.economicType === 'expense' && a.direction !== 'out') errors.push('Расход должен быть исходящим');
  if (['salary','purchase_refund'].includes(a.economicType!) && a.direction !== 'in') errors.push('Проверьте входящее направление');
  if (a.economicType === 'internal_transfer' && (!a.fromAccountId || !a.toAccountId || a.fromAccountId === a.toAccountId)) errors.push('Укажите разные счета отправления и получения');
  for (const [name,value,limit] of [['Объект',a.object,160],['Назначение',a.purpose,160],['Комментарий',a.comment,500],['Источник',f.label,160]] as const) errors.push(...textErrors(value,name,limit));
  return errors;
}
export function eventStatus(parts: Allocation[]): AccountingEvent['status'] {
  const n = parts.filter(a => a.classificationStatus === 'confirmed').length;
  return n === 0 ? 'pending' : n === parts.length ? 'confirmed' : 'partial';
}
export function createPending(op: BankOperation, origin: Origin = 'migration') {
  const event: AccountingEvent = { ...stamp(`event:${op.id}`), bankOperationId: op.id, factRevision: op.revision,
    mode: 'direct', status: 'pending', decisionOrigin: origin, ruleId: null, ruleVersion: null };
  event.createdAt = op.createdAt; event.updatedAt = op.updatedAt;
  const allocations = [allocationFromDecision(event.id,op.amountMinor,'principal',{},origin)];
  allocations[0].id = `principal:${op.id}`;
  if (op.feeMinor) { const fee = allocationFromDecision(event.id,op.feeMinor,'fee',{},origin); fee.id = `fee:${op.id}`; allocations.push(fee); }
  for (const a of allocations) { a.direction = op.direction; a.createdAt = op.createdAt; a.updatedAt = op.updatedAt; }
  return { event, allocations };
}
export function validateBundle(op: BankOperation, event: AccountingEvent, parts: Allocation[]): string[] {
  const errors = validateBank(op);
  if (event.bankOperationId !== op.id || event.factRevision !== op.revision) errors.push('Решение относится к другой версии банковского факта');
  if (!parts.length || parts.some(a => a.eventId !== event.id)) errors.push('Неполный набор составляющих');
  const principal = parts.filter(a => a.component === 'principal'), fee = parts.filter(a => a.component === 'fee');
  if (principal.reduce((s,a) => s+a.amountMinor,0) !== op.amountMinor || !principal.length) errors.push('Сумма частей должна равняться основной сумме');
  if (fee.reduce((s,a) => s+a.amountMinor,0) !== (op.feeMinor ?? 0) || fee.length > 1) errors.push('Комиссия должна учитываться отдельно один раз');
  for (const a of parts) {
    errors.push(...validateAllocation(a));
    if (a.classificationStatus === 'confirmed' && op.direction !== 'unknown' && a.direction !== op.direction && a.component !== 'fee') errors.push('Направление решения противоречит банковскому факту');
  }
  if (event.status !== eventStatus(parts)) errors.push('Статус события не соответствует частям');
  return errors;
}
