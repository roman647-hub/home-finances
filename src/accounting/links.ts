import { allocationFromDecision, unknownFunding, type Allocation, type BankOperation, type DirectoryEntry, type FinanceGraph } from './model.ts';
import { stableJSON } from '../classification/rules.ts';
export const usesLinkAccounting=(g:FinanceGraph)=>g.accountingLinks.length>0||g.accountingEvents.some(e=>e.mode!=='direct');
export const partsFor=(g:FinanceGraph,id:string)=>g.allocations.filter(a=>a.eventId===g.accountingEvents.find(e=>e.bankOperationId===id)?.id);
export function ownAccount(g:FinanceGraph,f:BankOperation,active=false):DirectoryEntry|undefined{
 const entries=g.localDirectory.filter(e=>e.kind==='account'&&e.confirmed&&(!active||e.enabled)&&e.accountKind===f.accountKind&&e.accountMask===f.accountMask);
 if(entries.length!==1)return;
 const e=entries[0],account=e.accountKind==='account'?e:g.localDirectory.find(a=>a.id===e.linkedAccountId&&a.kind==='account'&&a.accountKind==='account'&&a.confirmed&&(!active||a.enabled));
 return account?.owner==='own'?account:undefined;
}
export function connectedFacts(g:FinanceGraph,id:string){const ids=new Set([id]);let changed=true;while(changed){changed=false;for(const l of g.accountingLinks)if(ids.has(l.fromOperationId)||ids.has(l.toOperationId)){for(const value of [l.fromOperationId,l.toOperationId])if(!ids.has(value)){ids.add(value);changed=true;}}}return [...ids];}
export function refundDecision(a:Allocation){return {...a,economicType:'purchase_refund' as const,direction:'in' as const};}
export interface EffectivePart extends Allocation {operationId:string;date:string;time:string;expenseEffectMinor:number;salaryEffectMinor:number;relatedOperationIds:string[]}
// Ownership only; reporting periods and CSV remain a separate block.
export function effectiveParts(g:FinanceGraph):EffectivePart[]{
 const result:EffectivePart[]=[],events=new Map(g.accountingEvents.map(e=>[e.bankOperationId,e]));
 const parts=new Map<string,Allocation[]>();for(const a of g.allocations)parts.set(a.eventId,[...parts.get(a.eventId)??[],a]);
 const coveredTransfer=new Set<string>(),coveredFee=new Set<string>(),parentCoverage=new Map<string,number>(),paymentCoverage=new Map<string,number>(),refundCoverage=new Map<string,number>(),related=new Map<string,Set<string>>();
 for(const l of g.accountingLinks){
  if(l.kind==='transfer')(l.allocationId?coveredFee:coveredTransfer).add(l.toOperationId);
  if(l.kind==='terminal_payment'){
   parentCoverage.set(l.allocationId!, (parentCoverage.get(l.allocationId!)??0)+l.amountMinor);
   if(events.get(l.fromOperationId)?.mode==='allocated_transfer')paymentCoverage.set(l.toOperationId,(paymentCoverage.get(l.toOperationId)??0)+l.amountMinor);
  }
  if(l.kind==='refund')refundCoverage.set(`refund:${l.id}`,l.amountMinor);
  for(const [from,to] of [[l.fromOperationId,l.toOperationId],[l.toOperationId,l.fromOperationId]]){if(!related.has(from))related.set(from,new Set());related.get(from)!.add(to);}
 }
 for(const f of g.bankOperations){const event=events.get(f.id);if(!event)continue;
  for(const a of parts.get(event.id)??[]){
   let amount=a.amountMinor,pending=false;
   if(a.component==='principal'&&coveredTransfer.has(f.id)||a.component==='fee'&&coveredFee.has(f.id))continue;
   if(event.mode==='terminal_payments'&&a.component==='principal'&&(!a.economicType||a.economicType==='expense')){amount-=parentCoverage.get(a.id)??0;pending=true;}
   if(a.component==='principal')amount-=paymentCoverage.get(f.id)??0;
   if(!amount)continue;
   const part=pending?{...a,economicType:null,categoryId:null,priority:'unknown' as const,regularity:'unknown' as const,personal:'unknown' as const,fundingSource:unknownFunding(),classificationStatus:'pending' as const}:a;
   if(a.economicType==='purchase_refund'){
    const covered=refundCoverage.get(a.id)??0;
    if(!covered){result.push({...part,amountMinor:amount,classificationStatus:'pending',operationId:f.id,date:f.date,time:f.time,expenseEffectMinor:0,salaryEffectMinor:0,relatedOperationIds:[]});continue;}
    amount=-covered;
   }
   result.push({...part,amountMinor:amount,operationId:f.id,date:f.date,time:f.time,
    expenseEffectMinor:part.classificationStatus==='confirmed'&&['expense','purchase_refund'].includes(part.economicType??'')?amount:0,
    salaryEffectMinor:part.classificationStatus==='confirmed'&&part.economicType==='salary'?amount:0,
    relatedOperationIds:[...related.get(f.id)??[]].sort()});
  }
 }
 return result;
}
export function validateAccountingLinks(g:FinanceGraph){
 const fail=(s:string):never=>{throw new Error(s);};
 const facts=new Map(g.bankOperations.map(f=>[f.id,f])),parts=new Map(g.allocations.map(a=>[a.id,a]));
 const main=g.accountingLinks.filter(l=>l.kind==='transfer'&&l.allocationId===null),term=g.accountingLinks.filter(l=>l.kind==='terminal_payment'),refunds=g.accountingLinks.filter(l=>l.kind==='refund');
 const sum=(rows:typeof g.accountingLinks)=>rows.reduce((s,l)=>s+l.amountMinor,0);
 for(const e of g.accountingEvents){const f=facts.get(e.bankOperationId);if(e.mode!=='direct'&&(!f||!['transfer','withdrawal'].includes(f.bankType)))fail('Режим транзита доступен только переводу или снятию');if(e.mode==='cash_pending'&&(f?.bankType!=='withdrawal'||partsFor(g,f.id).some(a=>a.component==='principal'&&a.economicType!==null)))fail('Ожидающее снятие не должно содержать распределенный расход');}
 for(const l of g.accountingLinks){
  const from=facts.get(l.fromOperationId),to=facts.get(l.toOperationId);if(!from||!to||!l.confirmed||from.id===to.id||from.revision!==l.fromFactRevision||to.revision!==l.toFactRevision)fail('Связь требует подтвержденных актуальных банковских фактов');
  if(from!.currency!==to!.currency)fail('Валюты связанных фактов различаются');
  if(l.kind==='transfer'){
   if(l.allocationId===null){
    if(main.filter(a=>[a.fromOperationId,a.toOperationId].some(id=>id===from!.id||id===to!.id)).length!==1)fail('Плечо уже связано с другим переводом');
    if(l.amountMinor!==from!.amountMinor||l.amountMinor!==to!.amountMinor)fail('Основные суммы плеч должны совпадать');
    const x=ownAccount(g,from!),y=ownAccount(g,to!);if(!x||!y||x.id===y.id)fail('Нужны разные подтвержденные собственные счета');
    const a=partsFor(g,from!.id).filter(p=>p.component==='principal'),b=partsFor(g,to!.id).filter(p=>p.component==='principal');
    if(a.length!==1||b.length!==1||[...a,...b].some(p=>p.economicType!=='internal_transfer'||p.classificationStatus!=='confirmed'))fail('Оба плеча должны быть подтвержденным внутренним переводом');
    if(a[0].fromAccountId!==b[0].fromAccountId||a[0].toAccountId!==b[0].toAccountId||a[0].direction===b[0].direction||![a[0].fromAccountId,a[0].toAccountId].includes(x!.id)||![a[0].fromAccountId,a[0].toAccountId].includes(y!.id))fail('Направления или счета плеч противоречат друг другу');
    for(const [fact,p,account] of [[from!,a[0],x],[to!,b[0],y]] as const)if(p.direction!==(account!.id===p.fromAccountId?'out':'in')||fact.direction!=='unknown'&&fact.direction!==p.direction)fail('Направление плеча противоречит счетам');
    if(term.some(t=>[from!.id,to!.id].includes(t.fromOperationId)||[from!.id,to!.id].includes(t.toOperationId)))fail('Пара внутреннего перевода несовместима с транзитным распределением');
   }else{
    const owner=parts.get(l.allocationId),other=partsFor(g,to!.id).find(a=>a.component==='fee');
    if(!main.some(m=>m.fromOperationId===from!.id&&m.toOperationId===to!.id)||owner?.eventId!==g.accountingEvents.find(e=>e.bankOperationId===from!.id)?.id||owner?.component!=='fee'||owner.amountMinor!==l.amountMinor||other?.amountMinor!==l.amountMinor||g.accountingLinks.filter(m=>m.kind==='transfer'&&m.allocationId&&m.toOperationId===to!.id).length!==1)fail('Повтор комиссии должен явно ссылаться на равные комиссии одной пары');
   }
  }else if(l.kind==='terminal_payment'){
   const a=l.allocationId?parts.get(l.allocationId):undefined,source=g.accountingEvents.find(e=>e.bankOperationId===from!.id),target=partsFor(g,to!.id).filter(a=>a.component==='principal');
   if(!['transfer','withdrawal'].includes(from!.bankType)||!['payment','sbp_payment','debit'].includes(to!.bankType)||a?.eventId!==source?.id||a?.component!=='principal'||!source||!['allocated_transfer','terminal_payments'].includes(source.mode)||target.length!==1||!(target[0].economicType==='expense'&&target[0].classificationStatus==='confirmed'||source?.mode==='allocated_transfer'&&target[0].classificationStatus==='pending'))fail('Выберите исходную часть перевода/снятия и один подтвержденный конечный платеж');
   if(a!.economicType&&a!.economicType!=='expense')fail('Нерасходная часть не является транзитом конечного платежа');
   if(source!.mode==='allocated_transfer'&&(a!.economicType!=='expense'||a!.classificationStatus!=='confirmed'))fail('Распределять сейчас можно только подтвержденную расходную часть');
   if(sum(term.filter(t=>t.allocationId===a!.id))>a!.amountMinor||sum(term.filter(t=>t.toOperationId===to!.id))>to!.amountMinor)fail('Превышено покрытие части или конечного платежа');
   const modes=new Set(term.filter(t=>t.toOperationId===to!.id).map(t=>g.accountingEvents.find(e=>e.bankOperationId===t.fromOperationId)?.mode));if(modes.size>1)fail('Конечный платеж нельзя смешивать между двумя режимами учета');
  }else{
   const a=l.allocationId?parts.get(l.allocationId):undefined;
   if(!a||a.eventId!==g.accountingEvents.find(e=>e.bankOperationId===from!.id)?.id||a.economicType!=='expense'||a.classificationStatus!=='confirmed'||to!.direction!=='in'||to!.date<from!.date)fail('Возврат требует подтвержденную исходную расходную часть и входящий факт не раньше покупки');
   if(sum(refunds.filter(r=>r.toOperationId===to!.id))>to!.amountMinor)fail('Возвраты превышают сумму входящего факта');
   const snapshot=parts.get(`refund:${l.id}`);if(!snapshot||snapshot.amountMinor!==l.amountMinor||snapshot.eventId!==g.accountingEvents.find(e=>e.bankOperationId===to!.id)?.id||snapshot.classificationStatus!=='confirmed')fail('Нет подтвержденного снимка части возврата');
   const keys=['categoryId','categoryRevision','priority','regularity','personal','fundingSource','object','purpose','comment'];
   if(snapshot!.economicType!=='purchase_refund'||snapshot!.direction!=='in'||keys.some(k=>stableJSON(snapshot![k as keyof Allocation])!==stableJSON(a![k as keyof Allocation])))fail('Снимок возврата расходится с подтвержденным основанием');
  }
 }
 const base=effectiveParts({...g,accountingLinks:g.accountingLinks.filter(l=>l.kind!=='refund')});
 for(const id of new Set(refunds.map(l=>l.allocationId))){const available=base.find(a=>a.id===id&&a.economicType==='expense'&&a.classificationStatus==='confirmed')?.amountMinor??0;if(sum(refunds.filter(l=>l.allocationId===id))>available)fail('Возврат превышает невозвращенную учитываемую часть покупки');}

}
