import { categoryLabel, economicLabels, type FinanceGraph } from './accounting/model.ts';
import { stableJSON } from './classification/rules.ts';
import { canonicalTables, financeDB, readGraph } from './storage/database.ts';
import { deleteFinancialOperation } from './storage/finance-service.ts';

// UI-only receipt. Nothing is written to the backup format or database schema.
export type SavedEntry = { id:string; revision:number; automatic:boolean; pristine:boolean; snapshot:string; party:string; amountMinor:number; category:string; priority:string };
export type SaveFeedback = { key:string; entries:SavedEntry[]; ruleSaved:boolean };
function snapshot(graph:FinanceGraph,id:string){
 const fact=graph.bankOperations.find(f=>f.id===id);
 const events=graph.accountingEvents.filter(e=>e.bankOperationId===id).sort((a,b)=>a.id.localeCompare(b.id));
 const eventIds=new Set(events.map(e=>e.id));
 const parts=graph.allocations.filter(a=>eventIds.has(a.eventId)).sort((a,b)=>a.id.localeCompare(b.id));
 return stableJSON({fact,events,parts});
}
export function savedEntry(graph:FinanceGraph,id:string):SavedEntry{
 const fact=graph.bankOperations.find(f=>f.id===id);if(!fact)throw new Error('Сохраненная операция недоступна. Обновите список.');
 const eventIds=new Set(graph.accountingEvents.filter(e=>e.bankOperationId===id).map(e=>e.id));
 const parts=graph.allocations.filter(a=>eventIds.has(a.eventId));
 const priorities:Record<string,string>={mandatory:'Обязательные',additional:'Дополнительные',unknown:'Не определено',not_applicable:'Не применяется'};
 const unique=(values:string[])=>[...new Set(values)].join(' / ');
 return {id,revision:fact.revision,automatic:!!fact.autoSaved,pristine:fact.revision===1&&eventIds.size===1&&parts.length>0&&graph.accountingEvents.filter(e=>eventIds.has(e.id)).every(e=>e.revision===1)&&parts.every(p=>p.revision===1),snapshot:snapshot(graph,id),party:fact.party||'Без контрагента',amountMinor:fact.amountMinor,
  category:unique(parts.map(p=>categoryLabel(p)||(p.economicType?economicLabels[p.economicType]:'Ожидает классификации')))||'Ожидает классификации',
  priority:unique(parts.filter(p=>p.economicType==='expense').map(p=>priorities[p.priority]??'Не определено'))};
}
export async function undoSaved(entries:SavedEntry[],db=financeDB){
 if(!entries.length)return;
 // A batch is undone entirely or left intact. The existing deletion service keeps
 // tombstones and cancelled delivery receipts, and refuses links/funding impacts.
 await db.transaction('rw',canonicalTables(db),async()=>{
  const graph=await readGraph(db);
  for(const entry of entries){
   if(!entry.pristine||entry.revision!==1||snapshot(graph,entry.id)!==entry.snapshot)throw new Error('После сохранения операция изменилась или удалена. Проверьте ее в разделе «Операции».');
  }
  for(const entry of entries)await deleteFinancialOperation(entry.id,entry.revision,entry.automatic,db);
 });
}
