import { money } from './domain';
import { lastSavedOperation } from './intake-ui';
import { savedEntry } from './save-feedback';
import type { FinanceGraph } from './accounting/model';
export function LastOperationCard({graph,onOpen,disabled=false}:{graph:FinanceGraph;onOpen:(id:string)=>void;disabled?:boolean}){
 const fact=lastSavedOperation(graph.bankOperations);
 if(!fact)return <p className="last-operation-empty">Операций пока нет</p>;
 const entry=savedEntry(graph,fact.id);
 return <button type="button" className="last-operation" aria-label="Последняя сохраненная операция" disabled={disabled} onClick={()=>onOpen(fact.id)}>
  <span className="last-operation-title">Последняя сохраненная <span aria-hidden="true">›</span></span>
  <span className="last-operation-main"><strong>{entry.party}</strong><strong>{money(fact.amountMinor)}</strong></span>
  <span className="last-operation-meta">{fact.date.split('-').reverse().join('.')}{fact.time?` · ${fact.time}`:''} · {fact.accountMask}</span>
  <span className="last-operation-category">{entry.category}</span>
 </button>;
}
