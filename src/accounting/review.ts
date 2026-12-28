import { analyticsStatus, type FinanceGraph } from './model.ts';
import type { Draft } from '../domain.ts';
import type { SaveResult } from '../storage/finance-service.ts';

// One stored fact appears in one queue even if several allocations need work.
export function reviewQueue(graph:FinanceGraph,drafts:Draft[],results:Record<string,SaveResult>){
 const classification=new Set<string>(),analytics=new Set<string>();
 const eventsByFact=new Map<string,FinanceGraph['accountingEvents']>();
 const partsByEvent=new Map<string,FinanceGraph['allocations']>();
 for(const event of graph.accountingEvents){const rows=eventsByFact.get(event.bankOperationId)??[];rows.push(event);eventsByFact.set(event.bankOperationId,rows);}
 for(const part of graph.allocations){const rows=partsByEvent.get(part.eventId)??[];rows.push(part);partsByEvent.set(part.eventId,rows);}
 for(const fact of graph.bankOperations){
  const events=eventsByFact.get(fact.id)??[];
  const parts=events.flatMap(e=>partsByEvent.get(e.id)??[]);
  if(!events.length||!parts.length||events.some(e=>e.status!=='confirmed')||parts.some(a=>a.classificationStatus==='pending'))classification.add(fact.id);
  else if(parts.some(a=>analyticsStatus(a)==='incomplete'))analytics.add(fact.id);
 }
 const stored=new Set([...classification,...analytics]);
 const intake=drafts.filter(d=>{const r=results[d.id];return !r||!['saved','replayed','cancelled'].includes(r.status)&&!(r.operationId&&stored.has(r.operationId));});
 return {intake,classification:[...classification],analytics:[...analytics],total:intake.length+stored.size};
}
