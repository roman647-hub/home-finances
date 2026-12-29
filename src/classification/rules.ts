import { bankLabels } from '../domain.ts';
import { allocationFromDecision, categories, createPending, eventStatus, normalize, textErrors, validateBundle, validMinor, legacyTravel, decisionMetadata, validateDecisionMetadata,
  type BankOperation, type ClassificationRule, type DirectoryEntry, type RuleAction, type Allocation, type AccountingEvent, type Decision } from '../accounting/model.ts';

export function stableJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJSON).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${stableJSON(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
function canonicalParty(party: string, directory: DirectoryEntry[]): { value: string; ambiguous: boolean } {
  const key = normalize(party);
  const aliases = directory.filter(e => e.kind === 'party_alias' && e.enabled && e.confirmed && normalize(e.alias) === key);
  const targets = new Set(aliases.map(e => normalize(e.canonicalParty)));
  return { value: targets.size === 1 ? [...targets][0] : key, ambiguous: targets.size > 1 };
}
export function rulePriority(rule: ClassificationRule) {
  return rule.action.principal.length > 1 ? 3 : Object.keys(rule.conditions).some(k => k !== 'party') ? 2 : 1;
}
export function matchesRule(rule: ClassificationRule, op: BankOperation, directory: DirectoryEntry[]): boolean {
  const c = rule.conditions;
  if (c.bankType && c.bankType !== op.bankType) return false;
  if (c.amountMinor !== undefined && c.amountMinor !== op.amountMinor) return false;
  if(c.excludeAmountMinor!==undefined&&c.excludeAmountMinor===op.amountMinor)return false;
  if (c.accountMask && c.accountMask !== op.accountMask) return false;
  if (c.accountKind && c.accountKind !== op.accountKind) return false;
  if (c.party) {
    const a = canonicalParty(op.party ?? '',directory), b = canonicalParty(c.party,directory);
    if (a.ambiguous || b.ambiguous || a.value !== b.value) return false;
  }
  if (c.accountId) {
    const entry = directory.find(e => e.id === c.accountId && e.kind === 'account' && e.enabled && e.confirmed);
    if (!entry || op.accountKind === 'unknown' || entry.accountKind !== op.accountKind || entry.accountMask !== op.accountMask) return false;
    const sameMask = directory.filter(e => e.kind === 'account' && e.enabled && e.confirmed && e.accountKind === entry.accountKind && e.accountMask === entry.accountMask);
    if (sameMask.length !== 1) return false;
  }
  return true;
}
export function validateDirectory(e: DirectoryEntry, directory: DirectoryEntry[] = []): string[] {
  const errors = [...textErrors(e.label,'Название'),...textErrors(e.alias,'Алиас'),...textErrors(e.canonicalParty,'Контрагент')];
  if (!e.label.trim()) errors.push('Укажите название');
  if(e.fundScope!==undefined&&(!['fnb','cushion','other','unknown'].includes(e.fundScope)||e.kind!=='account'||e.owner!=='own'))errors.push('Периметр фонда задается только для собственного счета');
  if (e.kind === 'account') {
    if (!e.accountMask || !/^\*\d{4}$/.test(e.accountMask) || !['card','account'].includes(e.accountKind)) errors.push('Укажите маску и вид идентификатора');
    if (e.linkedAccountId) {
      const target = directory.find(a => a.id === e.linkedAccountId);
      if (e.accountKind !== 'card' || !target || target.kind !== 'account' || target.accountKind !== 'account' || !target.confirmed || e.linkedAccountId === e.id) errors.push('Карта связывается только с явно подтвержденным счетом');
    }
  } else if (e.kind === 'party_alias') {
    errors.push(...textErrors(e.alias,'Алиас'),...textErrors(e.canonicalParty,'Контрагент'));
    if (!e.alias.trim() || !e.canonicalParty.trim()) errors.push('Укажите алиас и подтвержденное имя');
    if (e.accountMask !== null || e.linkedAccountId !== null) errors.push('У алиаса нет банковского счета');
  } else errors.push('Неизвестный вид справочника');
  return errors;
}
export function validateRule(rule: ClassificationRule, directory: DirectoryEntry[] = []): string[] {
  const errors = [...textErrors(rule.name,'Название правила')];
  if (!rule.name.trim()) errors.push('Укажите название правила');
  if (!Number.isSafeInteger(rule.version) || rule.version < 1) errors.push('Некорректная версия правила');
  const c = rule.conditions;
  if (!Object.keys(c).length) errors.push('Нужно хотя бы одно условие');
  if (c.party !== undefined && (!c.party.trim() || textErrors(c.party,'Контрагент').length)) errors.push('Проверьте контрагента в условии');
  if (c.bankType && !Object.hasOwn(bankLabels,c.bankType)) errors.push('Проверьте банковский тип');
  if (c.amountMinor !== undefined && !validMinor(c.amountMinor)) errors.push('Проверьте точную сумму условия');
  if(c.excludeAmountMinor!==undefined&&(!validMinor(c.excludeAmountMinor)||c.excludeAmountMinor===c.amountMinor))errors.push('Проверьте исключенную сумму');
  if (c.accountMask !== undefined && !/^\*\d{4}$/.test(c.accountMask)) errors.push('Проверьте маску условия');
  if (c.accountKind !== undefined && !['card','account','unknown'].includes(c.accountKind)) errors.push('Проверьте вид счета');
  if (c.accountId && !directory.some(e => e.id === c.accountId && e.kind === 'account' && e.confirmed)) errors.push('Нет подтвержденного локального счета');
  const p = rule.action.principal;
  if (!Array.isArray(p) || p.length < 1 || p.length > 30) return [...errors,'Нужно от 1 до 30 частей'];
  if (p.some(a=>a.allocationId!==undefined)) errors.push('ID исторической части не входит в шаблон правила');
  if (p.length > 1 && (!c.amountMinor || p.some(a => !validMinor(a.amountMinor)) || p.reduce((s,a) => s+(a.amountMinor ?? 0),0) !== c.amountMinor || p.some(a => !a.decision.direction || a.decision.direction === 'unknown'))) errors.push('Составной шаблон требует точную сумму и явное направление каждой части');
  if (p.length === 1 && p[0].amountMinor !== null && (!validMinor(p[0].amountMinor) || c.amountMinor !== p[0].amountMinor)) errors.push('Фиксированная часть требует такого же условия суммы');
  for (const d of [...p.map(a => a.decision),...(rule.action.fee ? [rule.action.fee] : [])]) {
    errors.push(...validateDecisionShape(d));
    for (const id of [d.fromAccountId,d.toAccountId,d.fundingSource?.id]) if (id && !directory.some(e=>e.id===id&&e.kind==='account'&&e.confirmed)) errors.push('Неизвестный подтвержденный счет в действии правила');
  }
  return [...new Set(errors)];
}
export function validateDecisionShape(d: Decision): string[] {
  const errors: string[] = validateDecisionMetadata(d);
  for (const [k,v] of Object.entries(d)) {
    if (['object','purpose','comment'].includes(k)) {
      if (typeof v !== 'string') errors.push('Некорректный текст действия');
      else errors.push(...textErrors(v,k,k === 'comment' ? 500 : 160));
    }
  }
  // Missing fields in a rule are intentional; actual applicability is validated on a fact.
  const probe = allocationFromDecision('probe',1,'principal',d);
  probe.direction = d.direction ?? (d.economicType === 'salary' || d.economicType === 'purchase_refund' ? 'in' : d.economicType === 'expense' ? 'out' : 'unknown');
  // A rule may be partial, but it may not explicitly assert an invalid value.
  const explicit = Object.keys(d);
  const full = validateBundle({ id:'probe',revision:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z', date:'2026-01-01',time:'00:00',bankType:'transfer',amountMinor:1,currency:'RUB',party:null,accountMask:'*9012',accountKind:'unknown',feeMinor:null,direction:'unknown',quality:'reviewed',inputSource:'manual',autoSaved:false },
    { id:'probe',revision:1,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',bankOperationId:'probe',factRevision:1,mode:'direct',status:probe.classificationStatus,decisionOrigin:'rule',ruleId:null,ruleVersion:null },[probe]);
  if (explicit.includes('priority') && !['mandatory','additional','priority','basic','nonessential','unknown','not_applicable'].includes(d.priority!)) errors.push('Некорректная приоритетность');
  if (explicit.includes('regularity') && !['recurring','one_off','unknown','not_applicable'].includes(d.regularity!)) errors.push('Некорректная регулярность');
  if (explicit.includes('personal') && !['yes','no','unknown','not_applicable'].includes(d.personal!)) errors.push('Некорректный личный признак');
  if (d.economicType && !['expense','salary','internal_transfer','savings','capital_return','purchase_refund'].includes(d.economicType)) errors.push('Неизвестное назначение');
  if (d.economicType === 'expense' && ['priority','regularity','personal'].some(k => (d as Record<string,unknown>)[k] === 'not_applicable')) errors.push('У расхода признак не может быть неприменимым');
  if (d.fundingSource && full.some(e => e.toLocaleLowerCase('ru').includes('источник'))) errors.push('Проверьте источник средств действия');
  if (d.categoryId !== undefined && d.categoryId !== null && !['SALARY',...Object.keys(categories)].includes(d.categoryId)) errors.push('Неизвестная статья действия');
  if (d.direction !== undefined && !['in','out','unknown'].includes(d.direction)) errors.push('Некорректное направление действия');
  if (d.economicType) {
    const expense = d.economicType === 'expense' || d.economicType === 'purchase_refund';
    if (expense && d.categoryId === 'SALARY') errors.push('Расходу нужна расходная статья');
    if (d.economicType === 'salary' && d.categoryId && d.categoryId !== 'SALARY') errors.push('Зарплате соответствует только SALARY');
    if (!expense && d.economicType !== 'salary' && d.categoryId) errors.push('Статья неприменима к этому назначению');
    if (!expense && (d.priority && d.priority !== 'not_applicable' || d.regularity && d.regularity !== 'not_applicable' || d.personal && d.personal !== 'not_applicable')) errors.push('У нерасходного назначения признаки неприменимы');
    if (d.economicType === 'expense' && d.direction && d.direction !== 'out' || ['salary','purchase_refund'].includes(d.economicType) && d.direction && d.direction !== 'in') errors.push('Направление противоречит назначению');
    if (d.economicType === 'internal_transfer' && d.fromAccountId && d.fromAccountId === d.toAccountId) errors.push('Счета перевода должны различаться');
  }
  return [...new Set(errors)];
}
export function ruleOverlaps(a: ClassificationRule, b: ClassificationRule) {
  return Object.entries(a.conditions).every(([k,v]) => !(k in b.conditions) || (k === 'party' ? normalize(String(v)) === normalize(String((b.conditions as Record<string,unknown>)[k])) : v === (b.conditions as Record<string,unknown>)[k]));
}
export function selectRule(op: BankOperation, rules: ClassificationRule[], directory: DirectoryEntry[]) {
  const matching = rules.filter(r => r.enabled && r.confirmed && !validateRule(r,directory).length && matchesRule(r,op,directory));
  const rank = Math.max(0,...matching.map(rulePriority));
  const top = matching.filter(r => rulePriority(r) === rank).sort((a,b) => a.id.localeCompare(b.id));
  const conflict = new Set(top.map(r => stableJSON(r.action))).size > 1;
  return { rule: conflict ? null : top[0] ?? null, conflict, matching: top };
}
export interface ClassifiedBundle { event: AccountingEvent; allocations: Allocation[]; missing: string[]; errors: string[] }
export function applyAction(op: BankOperation, action?: RuleAction, rule?: ClassificationRule, manual = false, directory:DirectoryEntry[]=[]): ClassifiedBundle {
  const pending = createPending(op,manual ? 'manual' : 'rule');
  if (!action) return { ...pending, missing: ['Экономическое назначение'], errors: [] };
  const event = { ...pending.event, decisionOrigin: manual ? 'manual' as const : 'rule' as const,
    ruleId: rule?.id ?? null, ruleVersion: rule?.version ?? null };
  const parts: Allocation[] = [];
  const missing: string[] = [];
  const make = (amount: number, component: Allocation['component'], d: Decision, index: number) => {
    const a = allocationFromDecision(event.id,amount,component,d,event.decisionOrigin);
    a.id = component === 'fee' ? `fee:${op.id}` : index === 0 && action.principal.length === 1 ? `principal:${op.id}` : `part:${op.id}:${index}`;
    a.direction = d.direction ?? (component === 'fee' ? 'out' : op.direction);
    a.ruleId = rule?.id ?? null; a.ruleVersion = rule?.version ?? null;
    if (!d.economicType) missing.push(`${component === 'fee' ? 'Комиссия' : `Часть ${index+1}`}: экономическое назначение`);
    if (d.economicType === 'expense' || d.economicType === 'purchase_refund') {
      if (!d.categoryId) missing.push('Статья расхода');
      for (const [key,label] of [['priority','Приоритетность'],['regularity','Регулярность'],['personal','Личный признак']] as const) if (d[key] === undefined) missing.push(label);
      if(legacyTravel(d))missing.push('Распределите прежнюю общую статью путешествий');
      if(d.priority==='priority'||d.priority==='basic'||d.priority==='nonessential')missing.push('Выберите приоритетность нового классификатора');
    }
    if (d.economicType && a.direction === 'unknown') missing.push('Направление');
    if (d.economicType === 'internal_transfer' && (!d.fromAccountId || !d.toAccountId)) missing.push('Счета перевода');
    if(d.economicType==='savings'&&!d.savingsPurpose)missing.push('Назначение накоплений');
    if(d.economicType==='internal_transfer'&&d.fromAccountId&&d.toAccountId){
      const from=directory.find(e=>e.id===d.fromAccountId),to=directory.find(e=>e.id===d.toAccountId);
      if(!from||!to||![from,to].every(e=>e.kind==='account'&&e.accountKind==='account'&&e.enabled&&e.confirmed&&e.owner==='own'))missing.push('Подтвердите собственные счета перевода');
      if(from?.role==='reserve'&&(!from.fundScope||from.fundScope==='unknown'))missing.push('Уточните периметр резервного счета');
      if(from?.fundScope==='fnb'&&d.reservePurpose===undefined)missing.push('Назначение перевода из ФНБ');
    }
    if (d.economicType === 'purchase_refund') missing.push('Связь с исходной покупкой (блок 3)');
    parts.push(a);
  };
  action.principal.forEach((p,i) => make(p.amountMinor ?? op.amountMinor,'principal',p.decision,i));
  if (op.feeMinor) make(op.feeMinor,'fee',action.fee ?? {},0);
  event.status = eventStatus(parts);
  const errors = validateBundle(op,event,parts);
  return { event, allocations: parts, missing: [...new Set(missing)], errors };
}
export function actionFromAllocations(parts: Allocation[]): RuleAction {
  const decision = (a: Allocation): Decision => ({ ...decisionMetadata(a),economicType:a.economicType,categoryId:a.categoryId,
    priority:a.priority,regularity:a.regularity,personal:a.personal,fundingSource:structuredClone(a.fundingSource),
    direction:a.direction,fromAccountId:a.fromAccountId,toAccountId:a.toAccountId,object:a.object,purpose:a.purpose,comment:a.comment });
  const principal = parts.filter(a => a.component === 'principal');
  return { principal: principal.map(a => ({ amountMinor:principal.length === 1 ? null : a.amountMinor, decision:decision(a), allocationId:a.id })),
    ...(parts.some(a => a.component === 'fee') ? { fee:decision(parts.find(a => a.component === 'fee')!) } : {}) };
}

// Editor-only allocation IDs identify existing logical parts, never future facts.
export function actionForRule(action:RuleAction):RuleAction {
 return {...structuredClone(action),principal:action.principal.map(({allocationId: _id,...part})=>structuredClone(part))};
}
