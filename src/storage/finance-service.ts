import { validateAccountingLinks } from '../accounting/links.ts';
import { applyAction, actionForRule, matchesRule, selectRule, stableJSON, ruleOverlaps, rulePriority, validateDirectory, validateRule } from '../classification/rules.ts';
import { assertCompatibility, canonicalTables, financeDB, readGraph, type FinanceDB } from './database.ts';
import { createPending, eventStatus, factMatch, factFingerprint, possibleDuplicate, stamp, timestamp, validateBundle,
  type BankOperation, type RuleAction, type Allocation, type AccountingEvent, type ClassificationRule,
  type DirectoryEntry, type Tombstone } from '../accounting/model.ts';

const RECEIPT_TTL = 30 * 24 * 60 * 60 * 1000;
interface Receipt { operationId: string; state: 'saved' | 'cancelled'; expiresAt: number }
export interface SaveResult {
  status: 'saved' | 'duplicate' | 'review' | 'cancelled' | 'replayed'; operationId?: string; automatic?: boolean;
  reasons: string[]; duplicateIds?: string[]; accountingRiskIds?: string[]; ruleSaved?:boolean; exactDuplicate?:boolean;
}
function requireOpen(db: FinanceDB) { if (!db.isOpen()) throw new Error('База не открыта или обновлена в другом окне. Обновите приложение.'); }
function tombstone(entityType: Tombstone['entityType'], entityId: string, revision: number, match: Tombstone['factMatch'] = null): Tombstone {
  return { id:`${entityType}:${entityId}`,entityType,entityId,revision,deletedAt:timestamp(),factMatch:match };
}
async function validateReferences(parts: Allocation[], db: FinanceDB) {
  const directory = await db.localDirectory.toArray();
  for (const a of parts) {
    if(a.economicType==='internal_transfer'&&a.fromAccountId&&a.toAccountId&&![a.fromAccountId,a.toAccountId].every(id=>directory.some(e=>e.id===id&&e.kind==='account'&&e.accountKind==='account'&&e.owner==='own'&&e.enabled&&e.confirmed)))throw new Error('Внутренний перевод требует два подтвержденных собственных счета');
    for (const id of [a.fromAccountId,a.toAccountId]) if (id && !directory.some(e => e.id===id && e.kind==='account' && e.confirmed)) throw new Error('Счет назначения не подтвержден в локальном справочнике');
    if (a.fundingSource.id && !directory.some(e => e.id===a.fundingSource.id && e.kind==='account' && e.confirmed)) throw new Error('Неизвестный локальный источник средств');
  }
}
async function terminalPaymentRisks(op:BankOperation,parts:Allocation[],all:BankOperation[],db:FinanceDB):Promise<string[]> {
  // Ordinary expense transfers are independent facts. Only an explicitly selected
  // parent-owned transit mode can overlap a later terminal payment.
  if(!['payment','sbp_payment','debit'].includes(op.bankType)||!parts.some(a=>a.component==='principal'&&a.economicType==='expense'&&a.classificationStatus==='confirmed'))return [];
  const events=await db.accountingEvents.toArray(),allocations=await db.allocations.toArray(),links=await db.accountingLinks.toArray();
  return all.filter(f=>{
    if(!['transfer','withdrawal'].includes(f.bankType)||f.currency!==op.currency||f.date>op.date)return false;
    const event=events.find(e=>e.bankOperationId===f.id);
    if(event?.mode!=='allocated_transfer')return false;
    return allocations.some(a=>a.eventId===event.id&&a.component==='principal'&&a.economicType==='expense'&&a.classificationStatus==='confirmed'&&
      a.amountMinor>links.filter(l=>l.kind==='terminal_payment'&&l.allocationId===a.id).reduce((sum,l)=>sum+l.amountMinor,0));
  }).map(f=>f.id);
}
async function putBundle(op: BankOperation, event: AccountingEvent, parts: Allocation[], db: FinanceDB) {
  const errors = validateBundle(op,event,parts); if (errors.length) throw new Error(errors.join('. '));
  await validateReferences(parts,db);
  await db.bankOperations.add(op); await db.accountingEvents.add(event); await db.allocations.bulkAdd(parts);
}
export async function intakeOperation(op: BankOperation, options: {
  deliveryId: string; safeToAuto: boolean; manual?: boolean; action?: RuleAction; allowDuplicate?: boolean;
  allowUnknown?: boolean; rememberRule?:ClassificationRule; expectedRules?:string; expectedRule?: { id:string; version:number };
}, db = financeDB): Promise<SaveResult> {
  requireOpen(db);
  if (!/^[\w:.-]{1,220}$/.test(options.deliveryId)) throw new Error('Некорректный ID доставки');
  return db.transaction('rw',canonicalTables(db),async () => {
    await assertCompatibility(db);
    const receiptKey = `receipt:${options.deliveryId}`;
    const receipt = (await db.meta.get(receiptKey))?.value as Receipt | undefined;
    if (receipt && receipt.expiresAt>Date.now()) return {status:receipt.state==='cancelled'?'cancelled':'replayed',operationId:receipt.operationId,reasons:[]};
    const all = await db.bankOperations.toArray(); const tombs = await db.tombstones.toArray();
    const duplicates = all.filter(a => a.id===op.id || possibleDuplicate(a,op));
    const deleted = tombs.filter(t => t.entityType==='bankOperation' && (t.entityId===op.id || (t.factMatch && possibleDuplicate(t.factMatch,op))));
    if ((duplicates.length || deleted.length) && !options.allowDuplicate) return {status:'duplicate',exactDuplicate:!deleted.length&&duplicates.some(d=>factFingerprint(d)===factFingerprint(op)),duplicateIds:[...duplicates.map(d=>d.id),...deleted.map(t=>t.entityId)],reasons:[deleted.length?'Похожая операция была удалена. Повтор требует явного подтверждения.':duplicates.some(d=>factFingerprint(d)===factFingerprint(op))?'Операция уже существует':'Есть возможный дубль. Уточните факт или явно подтвердите отдельную операцию.']};
    if (all.some(a=>a.id===op.id) || tombs.some(t=>t.entityType==='bankOperation'&&t.entityId===op.id)) throw new Error('Этот ID уже использован. Для отдельного факта нужен новый ID.');
    const rules = await db.rules.toArray(), directory=await db.localDirectory.toArray();
    const resolution = selectRule(op,rules,directory);
    const automatic = !options.manual;
    if (automatic && (!options.safeToAuto || !resolution.rule || resolution.conflict)) return {status:'review',reasons:[resolution.conflict?'Противоречащие правила: выберите решение.':!resolution.rule?'Нужна классификация или подтвержденное правило.':'Подтвердите неоднозначные банковские поля.']};
    if (options.expectedRule && (!resolution.rule || resolution.rule.id!==options.expectedRule.id || resolution.rule.version!==options.expectedRule.version)) return {status:'review',reasons:['Правило изменилось. Проверьте новое решение.']};
    let rule = automatic ? resolution.rule! : undefined;
    if(options.rememberRule){
      if(!options.manual||options.expectedRules!==stableJSON(rules))throw new Error('Правила изменились. Проверьте решение заново.');
      const proposed={...options.rememberRule,action:actionForRule(options.rememberRule.action),confirmed:true,enabled:true};
      if(!op.party||!['payment','sbp_payment','debit'].includes(op.bankType)||op.feeMinor||proposed.action.fee||proposed.action.principal.length!==1||proposed.action.principal[0].amountMinor!==null||proposed.action.principal[0].decision.economicType!=='expense'||stableJSON(proposed.action)!==stableJSON(actionForRule(options.action!))||stableJSON(proposed.conditions)!==stableJSON({party:op.party,bankType:op.bankType}))throw new Error('Для этого решения используйте расширенный редактор правила либо сохраните без правила.');
      const errors=validateRule(proposed,directory);if(errors.length)throw new Error(errors.join('. '));
      if(rules.some(r=>r.enabled&&r.confirmed&&ruleOverlaps(r,proposed)&&rulePriority(r)===rulePriority(proposed)&&stableJSON(actionForRule(r.action))!==stableJSON(proposed.action)))throw new Error('Конфликт правил. Операция и правило не сохранены. Снимите флажок либо уточните правило в расширенном редакторе.');
      rule=rules.find(r=>r.enabled&&r.confirmed&&stableJSON(r.conditions)===stableJSON(proposed.conditions)&&stableJSON(actionForRule(r.action))===stableJSON(proposed.action))??proposed;

    }
    if (rule && (!rule.enabled || !rule.confirmed || !matchesRule(rule,op,directory))) return {status:'review',reasons:['Правило больше не применимо']};
    const action = automatic ? rule!.action : options.action;
    const bundle = action ? applyAction(op,action,rule,!automatic,directory) : {...createPending(op,'manual'),missing:['Экономическое назначение'],errors:[]};
    if (bundle.errors.length) {
      if (automatic) return {status:'review',reasons:bundle.errors};
      throw new Error(bundle.errors.join('. '));
    }
    if (bundle.missing.length && (automatic || !!options.rememberRule || !options.allowUnknown)) return {status:'review',reasons:bundle.missing};
    const accountingRisks=await terminalPaymentRisks(op,bundle.allocations,all,db);
    if(accountingRisks.length&&!options.allowDuplicate)return {status:'review',accountingRiskIds:accountingRisks,reasons:['Есть распределенный перевод/снятие и возможный конечный платеж. Автоматический учет остановлен. Сохраните факт в ожидании и проверьте связь либо подтвердите независимую операцию.']};
    if(options.rememberRule&&rule&&!rules.some(r=>r.id===rule!.id)){if(await db.tombstones.get(`rule:${rule.id}`))throw new Error('ID правила уже использован');await db.rules.add(rule);}
    const fact = {...op,autoSaved:automatic};
    await putBundle(fact,bundle.event,bundle.allocations,db);
    await db.meta.put({key:receiptKey,value:{operationId:fact.id,state:'saved',expiresAt:Date.now()+RECEIPT_TTL} satisfies Receipt});
    // Receipts are bounded transport metadata, never included in the backup.
    const receipts = (await db.meta.toArray()).filter(r=>r.key.startsWith('receipt:'));
    for (const row of receipts) if ((row.value as Receipt).expiresAt<=Date.now()) await db.meta.delete(row.key);
    if (receipts.length>1000) {
      const oldest = receipts.sort((a,b)=>(a.value as Receipt).expiresAt-(b.value as Receipt).expiresAt).slice(0,receipts.length-1000);
      await db.meta.bulkDelete(oldest.map(r=>r.key));
    }
    return {status:'saved',operationId:fact.id,automatic,reasons:[],...(options.rememberRule?{ruleSaved:true}:{})};
  });
}
export async function editFinancialOperation(op: BankOperation, expectedRevision: number, action: RuleAction | undefined, options: {allowUnknown:boolean; allowDuplicate?:boolean}, db=financeDB) {
  requireOpen(db);
  return db.transaction('rw',canonicalTables(db),async () => {
    await assertCompatibility(db);
    const existing = await db.bankOperations.get(op.id);
    if (!existing || existing.revision!==expectedRevision) throw new Error('Операция изменена в другом окне. Обновите список.');
    if ((await db.accountingLinks.toArray()).some(l=>l.fromOperationId===op.id||l.toOperationId===op.id)) throw new Error('Сначала подтвердите влияние правки на связанные факты');
    const duplicates=(await db.bankOperations.toArray()).some(f=>f.id!==op.id&&possibleDuplicate(f,op));
    if (duplicates&&!options.allowDuplicate) throw new Error('Похожая операция уже существует. Подтвердите отдельный факт.');
    const oldEvent=await db.accountingEvents.where('bankOperationId').equals(op.id).first();
    if (!oldEvent) throw new Error('Нет учетного события');
    if(oldEvent.mode!=='direct'||oldEvent.funding)throw new Error('Сначала подтвердите влияние правки выбранного режима учета');
    const oldParts=await db.allocations.where('eventId').equals(oldEvent.id).toArray();
    const factChanged=stableJSON(factMatch(existing))!==stableJSON(factMatch(op))||existing.direction!==op.direction;
    const fact={...op,revision:expectedRevision+1,createdAt:existing.createdAt,updatedAt:timestamp(),autoSaved:existing.autoSaved,inputSource:existing.inputSource};
    const bundle=action ? applyAction(fact,action,undefined,true,await db.localDirectory.toArray()) : {...createPending(fact,'manual'),missing:['Экономическое назначение'],errors:[]};
    if (bundle.errors.length) throw new Error(bundle.errors.join('. '));
    if (bundle.missing.length&&!options.allowUnknown) throw new Error(`Уточните: ${bundle.missing.join(', ')}`);
    const accountingRisks=await terminalPaymentRisks(fact,bundle.allocations,(await db.bankOperations.toArray()).filter(f=>f.id!==fact.id),db);
    if(accountingRisks.length&&!options.allowDuplicate)throw new Error('Возможен повторный учет распределенного перевода и конечного платежа. Подтвердите заведомо отдельный факт либо оставьте решение в ожидании.');
    // A changed bank fact requires a newly confirmed action; no old decision is copied implicitly.
    if (factChanged&&!action) bundle.event.status='pending';
    bundle.event={...bundle.event,id:oldEvent.id,revision:oldEvent.revision+1,createdAt:oldEvent.createdAt,updatedAt:timestamp()};
    const oldPrincipal=oldParts.filter(a=>a.component==='principal');
    let principalIndex=0;const assigned=new Set<string>();
    for (const a of bundle.allocations) {
      const requested=a.component==='principal'?action?.principal[principalIndex++]?.allocationId:undefined;
      if(requested&&!oldPrincipal.some(p=>p.id===requested))throw new Error('Составляющая уже изменена; обновите редактор');
      const previous=a.component==='fee'?oldParts.find(p=>p.component==='fee'):requested?oldPrincipal.find(p=>p.id===requested):oldPrincipal.length===1&&bundle.allocations.filter(p=>p.component==='principal').length===1?oldPrincipal[0]:undefined;
      a.id=previous?.id??crypto.randomUUID();
      if(assigned.has(a.id))throw new Error('Одна составляющая не может использоваться дважды');assigned.add(a.id);
      a.eventId=oldEvent.id;
      const old=oldParts.find(p=>p.id===a.id);
      if(old){a.createdAt=old.createdAt;a.revision=old.revision+1;}
      const marker=await db.tombstones.get(`allocation:${a.id}`);
      if(marker){a.revision=Math.max(a.revision,marker.revision+1);await db.tombstones.delete(marker.id);} a.updatedAt=timestamp();
    }
    const removed=oldParts.filter(p=>!bundle.allocations.some(a=>a.id===p.id));
    await validateReferences(bundle.allocations,db);
    const errors=validateBundle(fact,bundle.event,bundle.allocations);if(errors.length)throw new Error(errors.join('. '));
    await db.bankOperations.put(fact);await db.accountingEvents.put(bundle.event);
    await db.allocations.bulkDelete(oldParts.map(a=>a.id));await db.allocations.bulkAdd(bundle.allocations);
    await db.tombstones.bulkPut(removed.map(a=>tombstone('allocation',a.id,a.revision)));
  });
}
export async function deleteFinancialOperation(id:string,expectedRevision:number,undoAuto=false,db=financeDB) {
  requireOpen(db);
  return db.transaction('rw',canonicalTables(db),async () => {
    await assertCompatibility(db);
    const op=await db.bankOperations.get(id);if(!op||op.revision!==expectedRevision)throw new Error('Операция уже изменена или удалена. Обновите список.');
    const event=await db.accountingEvents.where('bankOperationId').equals(id).first();
    if((await db.accountingLinks.toArray()).some(l=>l.fromOperationId===id||l.toOperationId===id))throw new Error('Есть связанные факты. Сначала подтвердите влияние удаления.');
    if(undoAuto&&(!op.autoSaved||op.revision!==1||!event||event.revision!==1))throw new Error('После автосохранения были правки. Используйте обычное удаление после проверки.');
    if(event?.funding)throw new Error('Сначала подтвердите влияние удаления на финансирование');
    const parts=event?await db.allocations.where('eventId').equals(event.id).toArray():[];
    const markers=[tombstone('bankOperation',op.id,op.revision,factMatch(op)),...parts.map(a=>tombstone('allocation',a.id,a.revision)),...(event?[tombstone('event',event.id,event.revision)]:[])];
    await db.tombstones.bulkPut(markers);await db.allocations.bulkDelete(parts.map(a=>a.id));
    if(event)await db.accountingEvents.delete(event.id);await db.bankOperations.delete(id);
    for(const row of await db.meta.toArray())if(row.key.startsWith('receipt:')&&(row.value as Receipt).operationId===id)await db.meta.put({...row,value:{...(row.value as Receipt),state:'cancelled'}});
  });
}
export async function saveRule(rule:ClassificationRule,expectedVersion?:number,db=financeDB) {
  requireOpen(db);
  return db.transaction('rw',db.rules,db.localDirectory,db.tombstones,db.meta,async()=>{
    await assertCompatibility(db);
    const old=await db.rules.get(rule.id);
    if(old&&old.version!==expectedVersion)throw new Error('Правило изменено в другом окне.');
    if(!old&&await db.tombstones.get(`rule:${rule.id}`))throw new Error('Удаленное правило не восстанавливается молча. Создайте новое.');
    const next={...rule,version:old?old.version+1:1,createdAt:old?.createdAt??rule.createdAt,updatedAt:timestamp()};
    const errors=validateRule(next,await db.localDirectory.toArray());if(errors.length)throw new Error(errors.join('. '));
    await db.rules.put(next);return next;
  });
}
export async function deleteRule(id:string,expectedVersion:number,db=financeDB){
  return db.transaction('rw',db.rules,db.tombstones,db.meta,async()=>{
    await assertCompatibility(db);
    const old=await db.rules.get(id);if(!old||old.version!==expectedVersion)throw new Error('Правило уже изменено или удалено');
    await db.tombstones.put(tombstone('rule',id,old.version));await db.rules.delete(id);
  });
}
export async function saveDirectoryEntry(entry:DirectoryEntry,expectedRevision?:number,db=financeDB){
  return db.transaction('rw',canonicalTables(db),async()=>{
    await assertCompatibility(db);
    const old=await db.localDirectory.get(entry.id);if(old&&old.revision!==expectedRevision)throw new Error('Запись справочника изменена в другом окне');
    if(!old&&await db.tombstones.get(`directory:${entry.id}`))throw new Error('Удаленная запись требует явного нового создания');
    const next={...entry,revision:old?old.revision+1:1,createdAt:old?.createdAt??entry.createdAt,updatedAt:timestamp()};
    const directory=[...(await db.localDirectory.toArray()).filter(e=>e.id!==next.id),next];
    const errors=directory.flatMap(e=>validateDirectory(e,directory));
    for(const r of await db.rules.toArray())errors.push(...validateRule(r,directory));
    const referenced=(await db.allocations.toArray()).some(a=>[a.fromAccountId,a.toAccountId,a.fundingSource.id].includes(next.id));
    if(referenced&&(!next.confirmed||next.kind!=='account'))errors.push('Используемый счет должен оставаться подтвержденным счетом. Можно отключить запись.');
    if(errors.length)throw new Error([...new Set(errors)].join('. '));
    await db.localDirectory.put(next);validateAccountingLinks(await readGraph(db));return next;
  });
}
export async function deleteDirectoryEntry(id:string,expectedRevision:number,db=financeDB){
  return db.transaction('rw',canonicalTables(db),async()=>{
    await assertCompatibility(db);
    const old=await db.localDirectory.get(id);if(!old||old.revision!==expectedRevision)throw new Error('Запись справочника уже изменена');
    const used=(await db.allocations.toArray()).some(a=>[a.fromAccountId,a.toAccountId,a.fundingSource.id].includes(id))||(await db.localDirectory.toArray()).some(e=>e.linkedAccountId===id)||(await db.rules.toArray()).some(r=>r.conditions.accountId===id||stableJSON(r.action).includes(JSON.stringify(id)));
    if(used)throw new Error('Запись используется. Отключите ее вместо удаления; история и ссылки сохранятся.');
    await db.tombstones.put(tombstone('directory',id,old.revision));await db.localDirectory.delete(id);
  });
}
