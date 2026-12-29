import { allocationFromDecision, createPending, eventStatus, stamp, timestamp, validMinor, type Allocation, type BankOperation, type FinanceGraph, type ReservePurpose, type RuleAction } from '../accounting/model.ts';
import { connectedFacts, effectiveParts, ownAccount, partsFor, refundDecision } from '../accounting/links.ts';
import { applyAction, stableJSON } from '../classification/rules.ts';
import { decodeFinanceBackup, encodeFinanceBackup } from '../backup/format.ts';
import { assertCompatibility, canonicalTables, financeDB, readGraph, protectLinkAccounting, type FinanceDB } from './database.ts';
import { deleteFinancialOperation, editFinancialOperation } from './finance-service.ts';
export type LinkCommand=
 |{kind:'transfer';ownerId:string;otherId:string;outgoingId:string;feePolicy:'same'|'separate';reservePurpose?:ReservePurpose}
 |{kind:'terminal';parentId:string;paymentId:string;allocationId:string;amountMinor:number;mode:'allocated_transfer'|'terminal_payments'}
 |{kind:'refund';purchaseId:string;refundId:string;splits:{allocationId:string;amountMinor:number}[]}
 |{kind:'mode';parentId:string;mode:'allocated_transfer'|'terminal_payments'}
 |{kind:'unlink';operationId:string}
 |{kind:'delete';operationId:string;revision:number}
 |{kind:'edit';operation:BankOperation;revision:number;action:RuleAction|undefined;allowUnknown:boolean;allowDuplicate?:boolean};
export interface LinkPlan {command:LinkCommand;fingerprint:string;before:{expense:number;salary:number};after:{expense:number;salary:number}|null;affected:string[];linkCount:number;dates:string[];primaryDate?:string;fundingImpact:{date:string;amountMinor:number}[]}
const totals=(g:FinanceGraph)=>effectiveParts(g).reduce((s,a)=>{const expense=s.expense+a.expenseEffectMinor,salary=s.salary+a.salaryEffectMinor;if(!Number.isSafeInteger(expense)||!Number.isSafeInteger(salary))throw new Error('Итог превышает точный диапазон целых копеек');return {expense,salary};},{expense:0,salary:0});
function eventFor(g:FinanceGraph,id:string){const e=g.accountingEvents.find(e=>e.bankOperationId===id);if(!e)throw new Error('Операция уже удалена');return e;}
function factFor(g:FinanceGraph,id:string){const f=g.bankOperations.find(f=>f.id===id);if(!f)throw new Error('Банковский факт уже удален');return f;}
function changeParts(g:FinanceGraph,id:string,parts:Allocation[]){const e=eventFor(g,id);delete e.funding;e.revision++;e.updatedAt=timestamp();e.status=eventStatus(parts);e.decisionOrigin='manual';e.ruleId=null;e.ruleVersion=null;g.allocations=[...g.allocations.filter(a=>a.eventId!==e.id),...parts];}
function reset(g:FinanceGraph,id:string){const f=factFor(g,id),e=eventFor(g,id);const old=partsFor(g,id);const next=old.map(a=>({...allocationFromDecision(e.id,a.amountMinor,a.component,{},'manual'),id:a.id,revision:a.revision+1,createdAt:a.createdAt,updatedAt:timestamp(),direction:f.direction}));e.mode=f.bankType==='withdrawal'?'cash_pending':'direct';changeParts(g,id,next);}
function markLinkDeleted(g:FinanceGraph,id:string){const l=g.accountingLinks.find(l=>l.id===id);if(!l)return;g.tombstones.push({id:`link:${l.id}`,entityType:'link',entityId:l.id,revision:l.revision,deletedAt:timestamp(),factMatch:null});g.accountingLinks=g.accountingLinks.filter(l=>l.id!==id);}
function invalidate(g:FinanceGraph,id:string){const affected=connectedFacts(g,id);for(const l of [...g.accountingLinks])if(affected.includes(l.fromOperationId))markLinkDeleted(g,l.id);for(const factId of affected)reset(g,factId);return affected;}
function link(g:FinanceGraph,kind:'transfer'|'terminal_payment'|'refund',from:string,to:string,allocationId:string|null,amountMinor:number){
 if(!validMinor(amountMinor))throw new Error('Укажите положительную сумму в копейках');
 const l={...stamp(),kind,fromOperationId:from,toOperationId:to,allocationId,amountMinor,fromFactRevision:factFor(g,from).revision,toFactRevision:factFor(g,to).revision,confirmed:true};g.accountingLinks.push(l);return l;
}
function updateRefund(g:FinanceGraph,id:string){
 const f=factFor(g,id),e=eventFor(g,id),old=partsFor(g,id),parts=old.filter(a=>a.component==='fee');
 const links=g.accountingLinks.filter(l=>l.kind==='refund'&&l.toOperationId===id);
 for(const l of links){const source=g.allocations.find(a=>a.id===l.allocationId);if(!source)throw new Error('Исходная часть возврата удалена');const key=`refund:${l.id}`,previous=old.find(a=>a.id===key);parts.push({...allocationFromDecision(e.id,l.amountMinor,'principal',refundDecision(source),'manual'),id:key,...(previous?{revision:previous.revision,createdAt:previous.createdAt,updatedAt:previous.updatedAt}:{})});}
 const remaining=f.amountMinor-links.reduce((s,l)=>s+l.amountMinor,0);if(remaining<0)throw new Error('Возврат превышает входящую сумму');if(remaining){const previous=old.find(a=>a.component==='principal'&&a.classificationStatus==='pending'),key=previous?.id??crypto.randomUUID();parts.push({...allocationFromDecision(e.id,remaining,'principal',{},'manual'),id:key,direction:'in',...(previous?{revision:previous.revision+1,createdAt:previous.createdAt}:{})});}
 for(const a of old)if(!parts.some(p=>p.id===a.id))g.tombstones.push({id:`allocation:${a.id}`,entityType:'allocation',entityId:a.id,revision:a.revision,deletedAt:timestamp(),factMatch:null});
 g.tombstones=g.tombstones.filter(t=>!(t.entityType==='allocation'&&parts.some(a=>a.id===t.entityId)));
 changeParts(g,id,parts);
}
function transform(current:FinanceGraph,c:LinkCommand){
 const g=structuredClone(current);
 if(c.kind==='transfer'){
  const owner=factFor(g,c.ownerId),other=factFor(g,c.otherId);if(owner.id===other.id||![owner.id,other.id].includes(c.outgoingId))throw new Error('Выберите два разных плеча и исходящее плечо');
  if(g.accountingLinks.some(l=>[owner.id,other.id].includes(l.fromOperationId)||[owner.id,other.id].includes(l.toOperationId)))throw new Error('У выбранных фактов уже есть связи. Сначала проверьте влияние разрыва группы.');
  const out=factFor(g,c.outgoingId),incoming=out.id===owner.id?other:owner,from=ownAccount(g,out,true),to=ownAccount(g,incoming,true);
  if(!from||!to||from.id===to.id||out.direction==='in'||incoming.direction==='out'||out.amountMinor!==incoming.amountMinor)throw new Error('Проверьте суммы, направления и разные подтвержденные собственные счета');
  for(const f of [owner,other]){
   const e=eventFor(g,f.id),old=partsFor(g,f.id),principal=old.filter(a=>a.component==='principal');if(principal.length!==1)throw new Error('Пара перевода требует одну основную часть у каждого плеча');
   const action={principal:[{amountMinor:null,decision:{economicType:'internal_transfer' as const,direction:f.id===out.id?'out' as const:'in' as const,fromAccountId:from.id,toAccountId:to.id,...(c.reservePurpose?{reservePurpose:c.reservePurpose}:{})}}]};
   const check=applyAction(f,action,undefined,true,g.localDirectory);const missing=check.missing.filter(m=>!m.includes('Комиссия'));if(check.errors.length||missing.length)throw new Error([...check.errors,...missing].join('. '));
   const a={...check.allocations[0],id:principal[0].id,eventId:e.id,revision:principal[0].revision+1,createdAt:principal[0].createdAt};e.mode='direct';changeParts(g,f.id,[a,...old.filter(a=>a.component==='fee')]);
  }
  link(g,'transfer',owner.id,other.id,null,owner.amountMinor);
  if(!['same','separate'].includes(c.feePolicy))throw new Error('Подтвердите, одна это комиссия или разные');
  if(c.feePolicy==='same'){const a=partsFor(g,owner.id).find(a=>a.component==='fee'),b=partsFor(g,other.id).find(a=>a.component==='fee');if(!a||!b||a.amountMinor!==b.amountMinor)throw new Error('Одной комиссией можно признать только две явно равные комиссии');link(g,'transfer',owner.id,other.id,a.id,a.amountMinor);}
 }else if(c.kind==='terminal'){
  const e=eventFor(g,c.parentId);if(g.accountingLinks.some(l=>l.kind==='terminal_payment'&&l.fromOperationId===c.parentId)&&e.mode!==c.mode)throw new Error('Сначала отдельно подтвердите смену режима учета');
  e.mode=c.mode;e.revision++;e.updatedAt=timestamp();link(g,'terminal_payment',c.parentId,c.paymentId,c.allocationId,c.amountMinor);
 }else if(c.kind==='refund'){
  if(!c.splits.length)throw new Error('Выберите исходные части и суммы возврата');
  if(new Set(c.splits.map(s=>s.allocationId)).size!==c.splits.length)throw new Error('Исходная часть указана дважды');
  for(const s of c.splits){if(!partsFor(g,c.purchaseId).some(a=>a.id===s.allocationId))throw new Error('Часть относится к другой покупке');link(g,'refund',c.purchaseId,c.refundId,s.allocationId,s.amountMinor);}
  updateRefund(g,c.refundId);
 }else if(c.kind==='mode'){
  const f=factFor(g,c.parentId),e=eventFor(g,c.parentId);if(!['transfer','withdrawal'].includes(f.bankType)||g.accountingLinks.some(l=>l.kind==='transfer'&&(l.fromOperationId===f.id||l.toOperationId===f.id)))throw new Error('Этот факт не является транзитным переводом/снятием');
  const group=connectedFacts(g,f.id),refundIds=new Set<string>();for(const l of [...g.accountingLinks])if(l.kind==='refund'&&group.includes(l.fromOperationId)){refundIds.add(l.toOperationId);markLinkDeleted(g,l.id);}for(const id of refundIds)updateRefund(g,id);
  e.mode=c.mode;e.revision++;e.updatedAt=timestamp();
 }else{const id=c.kind==='edit'?c.operation.id:c.operationId;invalidate(g,id);if(c.kind==='edit')eventFor(g,id).mode='direct';}
 return g;
}
async function snapshot(db:FinanceDB){return {graph:await readGraph(db),meta:await db.meta.toArray(),legacy:await db.operations.toArray()};}
export async function prepareLinkChange(command:LinkCommand,db=financeDB):Promise<LinkPlan>{
 return db.transaction('r',[...canonicalTables(db),db.operations],async()=>{
  await assertCompatibility(db);const state=await snapshot(db),next=transform(state.graph,command);const mutation=command.kind==='edit'||command.kind==='delete';
  if(!mutation)decodeFinanceBackup(encodeFinanceBackup(next,[],'links-preview'));
  const id=command.kind==='transfer'?command.ownerId:command.kind==='terminal'||command.kind==='mode'?command.parentId:command.kind==='refund'?command.refundId:command.kind==='edit'?command.operation.id:command.operationId;
  const affected=[...new Set([...connectedFacts(state.graph,id),...connectedFacts(next,id)])];
  return {command,fundingImpact:state.graph.accountingEvents.filter(e=>e.funding&&affected.includes(e.bankOperationId)).map(e=>({date:factFor(state.graph,e.bankOperationId).date,amountMinor:e.funding!.parts.reduce((s,p)=>s+p.amountMinor,0)})),primaryDate:command.kind==='transfer'?factFor(next,command.ownerId).date:undefined,fingerprint:stableJSON(state),before:totals(state.graph),after:mutation?null:totals(next),affected,linkCount:state.graph.accountingLinks.filter(l=>affected.includes(l.fromOperationId)||affected.includes(l.toOperationId)).length,dates:affected.map(id=>`${factFor(next,id).date} ${factFor(next,id).time}`)};
 });
}
export async function commitLinkChange(plan:LinkPlan,db:FinanceDB=financeDB){
 return db.transaction('rw',[...canonicalTables(db),db.operations],async()=>{
  await assertCompatibility(db);const state=await snapshot(db);if(stableJSON(state)!==plan.fingerprint)throw new Error('Данные изменились после предпросмотра. Повторите выбор и проверьте влияние.');
  const next=transform(state.graph,plan.command);
  for(const key of ['accountingEvents','allocations','accountingLinks','tombstones'] as const){await db.table(key).clear();await db.table(key).bulkPut(next[key]);}
  const c=plan.command;
  if(c.kind==='edit')await editFinancialOperation(c.operation,c.revision,c.action,{allowUnknown:c.allowUnknown,allowDuplicate:c.allowDuplicate},db);
  if(c.kind==='delete')await deleteFinancialOperation(c.operationId,c.revision,false,db);
  const result=await readGraph(db);decodeFinanceBackup(encodeFinanceBackup(result,[],'links-commit'));
  await protectLinkAccounting(db);return result;
 });
}
