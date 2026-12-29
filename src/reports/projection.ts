import { effectiveParts, type EffectivePart } from '../accounting/links.ts';
import { analyticsStatus, businessPriority, categories, categoryLabel, type FinanceGraph, type BankOperation } from '../accounting/model.ts';
import { periodBounds, intervals, type PeriodSpec } from './period.ts';
export function sum(values:Iterable<number>){let n=0;for(const value of values){if(!Number.isSafeInteger(value)||!Number.isSafeInteger(n+value))throw new Error('Сумма превышает допустимую точность');n+=value;}return n;}
export interface ReportRow extends EffectivePart {fact:BankOperation;accountId:string;categoryName:string;analyticsStatus:string;relatedAllocationIds:string[];fundingRole:string;fundingPurpose:string;fundingEffectMinor:number;savingsEffectMinor:number}
export function project(graph:FinanceGraph,period:PeriodSpec):ReportRow[]{
 const bounds=periodBounds(period),facts=new Map(graph.bankOperations.map(f=>[f.id,f]));
 const events=new Map(graph.accountingEvents.map(e=>[e.id,e])),partsByFact=new Map<string,string[]>();
 const relatedByFact=new Map<string,Set<string>>(),accountLookup=new Map<string,string[]>();
 for(const a of graph.allocations){const factId=events.get(a.eventId)?.bankOperationId;if(factId){const ids=partsByFact.get(factId)??[];ids.push(a.id);partsByFact.set(factId,ids);}}
 for(const e of graph.localDirectory)if(e.kind==='account'&&e.confirmed){const key=`${e.accountKind}:${e.accountMask}`,ids=accountLookup.get(key)??[];ids.push(e.id);accountLookup.set(key,ids);}
 for(const l of graph.accountingLinks)for(const factId of [l.fromOperationId,l.toOperationId]){const set=relatedByFact.get(factId)??new Set<string>();if(l.allocationId)set.add(l.allocationId);if(l.kind==='refund')set.add(`refund:${l.id}`);for(const id of [l.fromOperationId,l.toOperationId])for(const part of partsByFact.get(id)??[])set.add(part);relatedByFact.set(factId,set);}
 return effectiveParts(graph).filter(a=>!bounds||a.date>=bounds.from&&a.date<=bounds.to).map(a=>{
  const fact=facts.get(a.operationId)!;const accounts=accountLookup.get(`${fact.accountKind}:${fact.accountMask}`)??[];
  const related=new Set(relatedByFact.get(fact.id)??[]);related.delete(a.id);
  const event=events.get(a.eventId),funding=event?.funding?.parts.find(p=>p.allocationId===a.id);
  return {...a,fact,accountId:accounts.length===1?accounts[0]:'',categoryName:categoryLabel(a),analyticsStatus:analyticsStatus(a),relatedAllocationIds:[...related].sort(),
   fundingRole:funding?'fnb':'not_applicable',fundingPurpose:funding?event!.funding!.purpose:'not_applicable',fundingEffectMinor:funding?.amountMinor??0,
   savingsEffectMinor:a.classificationStatus==='confirmed'&&a.economicType==='savings'?a.amountMinor:0};
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.time.localeCompare(b.time)||a.eventId.localeCompare(b.eventId)||a.id.localeCompare(b.id));
}
export type CompletenessKey='priority'|'regularity'|'personal'|'all';
export const known=(r:ReportRow,key:CompletenessKey):boolean=>key==='all'?(['priority','regularity','personal'] as const).every(k=>known(r,k)):key==='priority'?['mandatory','additional'].includes(r.priority):key==='regularity'?['recurring','one_off'].includes(r.regularity):['yes','no'].includes(r.personal);
export function report(graph:FinanceGraph,period:PeriodSpec){
 const rows=project(graph,period),expenses=rows.filter(r=>r.expenseEffectMinor!==0),base=rows.filter(r=>r.classificationStatus==='confirmed'&&r.economicType==='expense'&&r.amountMinor>0);
 const total=sum(expenses.map(r=>r.expenseEffectMinor));
 const group=(keys:string[],pick:(r:ReportRow)=>string)=>keys.map(key=>({key,rows:expenses.filter(r=>pick(r)===key),amount:sum(expenses.filter(r=>pick(r)===key).map(r=>r.expenseEffectMinor))}));
 const dates=rows.map(r=>r.date).sort(),bounds=periodBounds(period)??(dates.length?{from:dates[0],to:dates.at(-1)!}:null),bins=intervals(bounds);
 const completeness=(['priority','regularity','personal','all'] as const).map(key=>({key,baseCount:base.length,baseAmount:sum(base.map(r=>r.amountMinor)),knownCount:base.filter(r=>known(r,key)).length,knownAmount:sum(base.filter(r=>known(r,key)).map(r=>r.amountMinor)),missing:base.filter(r=>!known(r,key))}));
 return {rows,expenses,total,bounds,
  categories:group(Object.keys(categories),r=>r.categoryId??''),
  travel:sum(expenses.filter(r=>['E09','E12','E13','E14'].includes(r.categoryId??'')).map(r=>r.expenseEffectMinor)),
  priority:group(['mandatory','additional','unknown'],r=>businessPriority(r.priority)),regularity:group(['recurring','one_off','unknown'],r=>r.regularity),personal:group(['yes','no','unknown'],r=>r.personal),
  salary:sum(rows.map(r=>r.salaryEffectMinor)),savings:['investment','pension','insurance','unknown'].map(key=>({key,amount:sum(rows.filter(r=>(r.savingsPurpose??'unknown')===key).map(r=>r.savingsEffectMinor)),rows:rows.filter(r=>r.savingsEffectMinor!==0&&(r.savingsPurpose??'unknown')===key)})),
  funding:['personal','living','repair','other','unknown'].map(key=>({key,amount:sum(rows.filter(r=>r.fundingPurpose===key).map(r=>r.fundingEffectMinor)),rows:rows.filter(r=>r.fundingPurpose===key&&r.fundingEffectMinor!==0)})),
  pending:['in','out','unknown'].map(key=>{const parts=rows.filter(r=>r.classificationStatus==='pending'&&r.direction===key);return {key,count:parts.length,amount:sum(parts.map(r=>Math.abs(r.amountMinor))),rows:parts};}),completeness,
  dynamics:{scale:bins.scale,items:bins.items.map(bin=>({...bin,amount:sum(expenses.filter(r=>r.date>=bin.from&&r.date<=bin.to).map(r=>r.expenseEffectMinor)),rows:expenses.filter(r=>r.date>=bin.from&&r.date<=bin.to)}))}};
}
