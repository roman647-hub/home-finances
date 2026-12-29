import { effectiveParts } from '../accounting/links.ts';
import { timestamp, type FinanceGraph, type FundingSnapshot, type ReservePurpose } from '../accounting/model.ts';
import { stableJSON } from '../classification/rules.ts';
import { assertCompatibility, canonicalTables, financeDB, readGraph, type FinanceDB } from '../storage/database.ts';
import { encodeFinanceBackup } from '../backup/format.ts';
export function fundingContext(g:FinanceGraph){const parts=new Map<string,ReturnType<typeof effectiveParts>>();for(const a of effectiveParts(g)){const rows=parts.get(a.eventId)??[];rows.push(a);parts.set(a.eventId,rows);}return {events:new Map(g.accountingEvents.map(e=>[e.id,e])),directory:new Map(g.localDirectory.map(e=>[e.id,e])),parts};}
export function fundingCandidate(g:FinanceGraph,eventId:string,purpose:ReservePurpose,context=fundingContext(g)):FundingSnapshot{
 if(!['personal','living','repair','other','unknown'].includes(purpose))throw new Error('Подтвердите назначение финансирования');
 const event=context.events.get(eventId);if(!event)throw new Error('Операция удалена');
 const parts=(context.parts.get(eventId)??[]).filter(a=>a.eventId===eventId&&a.component==='principal'&&a.classificationStatus==='confirmed'&&a.economicType==='internal_transfer');
 if(!parts.length)throw new Error('Нет учитываемого подтвержденного внутреннего перевода');
 const from=context.directory.get(parts[0].fromAccountId??''),to=context.directory.get(parts[0].toAccountId??'');
 if(!from||!to||!from.confirmed||!to.confirmed||from.kind!=='account'||to.kind!=='account'||from.accountKind!=='account'||to.accountKind!=='account'||from.owner!=='own'||to.owner!=='own'||from.fundScope!=='fnb'||to.role!=='current'||to.fundScope==='fnb'||from.role==='unknown')throw new Error('Нужны подтвержденный ФНБ и отдельный собственный текущий счет');
 if(parts.some(a=>a.fromAccountId!==from.id||a.toAccountId!==to.id))throw new Error('Уточните разные направления частей отдельно');
 return {version:1,confirmedAt:timestamp(),fromAccountId:from.id,toAccountId:to.id,fromRevision:from.revision,toRevision:to.revision,fromRole:from.role,fromScope:'fnb',toRole:'current',purpose,parts:parts.map(a=>({allocationId:a.id,amountMinor:a.amountMinor}))};
}
export function validateFunding(g:FinanceGraph){
 const effective=new Map(effectiveParts(g).map(a=>[a.id,a]));
 for(const e of g.accountingEvents)if(e.funding){const s=e.funding;
  if(s.version!==1||!Number.isFinite(Date.parse(s.confirmedAt))||s.fromAccountId===s.toAccountId||s.fromScope!=='fnb'||s.toRole!=='current'||!['reserve','current','investment','other'].includes(s.fromRole)||!['personal','living','repair','other','unknown'].includes(s.purpose)||!Number.isSafeInteger(s.fromRevision)||s.fromRevision<1||!Number.isSafeInteger(s.toRevision)||s.toRevision<1||!s.parts.length||s.parts.length>30||new Set(s.parts.map(p=>p.allocationId)).size!==s.parts.length)throw new Error('Некорректный снимок финансирования');
  for(const p of s.parts){const a=effective.get(p.allocationId);if(!a||a.eventId!==e.id||a.component!=='principal'||a.classificationStatus!=='confirmed'||a.economicType!=='internal_transfer'||a.fromAccountId!==s.fromAccountId||a.toAccountId!==s.toAccountId||p.amountMinor!==a.amountMinor)throw new Error('Снимок финансирования не соответствует учитываемой части');}
 }
}
export async function confirmFunding(eventId:string,purpose:ReservePurpose,expectedGraph:string,remove=false,db:FinanceDB=financeDB){
 return db.transaction('rw',canonicalTables(db),async()=>{
  await assertCompatibility(db);const g=await readGraph(db);if(stableJSON(g)!==expectedGraph)throw new Error('Данные изменились. Проверьте финансирование заново.');
  const e=g.accountingEvents.find(e=>e.id===eventId);if(!e)throw new Error('Операция удалена');
  if(remove)delete e.funding;else e.funding=fundingCandidate(g,eventId,purpose);
  e.revision++;e.updatedAt=timestamp();encodeFinanceBackup(g,[],'0.4.0');await db.accountingEvents.put(e);
  const c=(await db.meta.get('compatibility'))!.value as {minClient:number};await db.meta.put({key:'compatibility',value:{...c,minClient:Math.max(c.minClient,5)}});
 });
}
