import { usesLinkAccounting } from '../accounting/links.ts';
import { emptyGraph, factFingerprint, possibleDuplicate, type FinanceGraph, type LegacyChange } from '../accounting/model.ts';
import { stableJSON } from '../classification/rules.ts';
import { assertCompatibility, canonicalTables,protectLinkAccounting, financeDB, readGraph, type FinanceDB } from '../storage/database.ts';
import { validateGraph, type DecodedBackup } from './format.ts';

export interface RestorePlan {
  additions:FinanceGraph; saved:number; skipped:number; conflicts:number; deleted:number; notices:string[];
  removeTombstones:string[]; legacyPending:LegacyChange[];
}
const semantic=(value:object)=>stableJSON(Object.fromEntries(Object.entries(value).filter(([k])=>!['id','createdAt','updatedAt','revision'].includes(k))));
export function planFinanceRestore(incoming:DecodedBackup,current:FinanceGraph,restoreDeleted=false):RestorePlan{
  const source=incoming.snapshot, additions=emptyGraph();
  const plan:RestorePlan={additions,saved:0,skipped:0,conflicts:0,deleted:0,notices:[],removeTombstones:[],legacyPending:source.legacyPending};
  const mapping={facts:new Map<string,string>(),events:new Map<string,string>(),parts:new Map<string,string>(),rules:new Map<string,string>(),directory:new Map<string,string>()};
  const blockedDirectory=new Set<string>(); let dependencyConflict=false;
  const marker=(kind:string,id:string)=>current.tombstones.find(t=>t.entityType===kind&&t.entityId===id);
  function allowDeleted(kind:string,id:string){const t=marker(kind,id);if(!t)return true;if(!restoreDeleted){plan.deleted++;return false;}plan.removeTombstones.push(t.id);return true;}
  for(const section of ['localDirectory','rules'] as const){
    const map=section==='rules'?mapping.rules:mapping.directory;
    const kind=section==='rules'?'rule':'directory';
    for(const entity of source[section]){
      const byId=current[section].find(e=>e.id===entity.id);
      if(byId){map.set(entity.id,byId.id);if(semantic(entity)!==semantic(byId)){plan.conflicts++;if(section==='localDirectory')blockedDirectory.add(entity.id);}continue;}
      if(!allowDeleted(kind,entity.id))continue;
      const match=current[section].find(e=>semantic(e)===semantic(entity));
      if(match){map.set(entity.id,match.id);continue;}
      if(section==='localDirectory'){
        const entry=entity as FinanceGraph['localDirectory'][number];
        const collision=entry.kind==='account'&&[...current.localDirectory,...additions.localDirectory].some(e=>e.kind==='account'&&e.accountKind===entry.accountKind&&e.accountMask===entry.accountMask);
        if(collision){plan.conflicts++;dependencyConflict=true;continue;}
      }
      map.set(entity.id,entity.id);(additions[section] as typeof source[typeof section]).push(structuredClone(entity) as never);
    }
  }
  for(const entry of additions.localDirectory)if(entry.linkedAccountId){if(blockedDirectory.has(entry.linkedAccountId))dependencyConflict=true;entry.linkedAccountId=mapping.directory.get(entry.linkedAccountId)??entry.linkedAccountId;}
  const remapDecision=(d:Record<string,unknown>)=>{
    for(const key of ['fromAccountId','toAccountId'])if(typeof d[key]==='string'){
      if(blockedDirectory.has(d[key] as string))dependencyConflict=true;d[key]=mapping.directory.get(d[key] as string)??d[key];
    }
    const f=d.fundingSource as {id:string|null}|undefined;
    if(f?.id){if(blockedDirectory.has(f.id))dependencyConflict=true;f.id=mapping.directory.get(f.id)??f.id;}
  };
  for(const rule of additions.rules){
    if(rule.conditions.accountId){if(blockedDirectory.has(rule.conditions.accountId))dependencyConflict=true;rule.conditions.accountId=mapping.directory.get(rule.conditions.accountId)??rule.conditions.accountId;}
    for(const p of rule.action.principal)remapDecision(p.decision as Record<string,unknown>);
    if(rule.action.fee)remapDecision(rule.action.fee as Record<string,unknown>);
  }
  const reserved=new Set(source.bankOperations.filter(f=>current.bankOperations.some(e=>e.id===f.id)).map(f=>f.id));
  const available=current.bankOperations.filter(f=>!reserved.has(f.id));const used=new Set<string>();
  for(const fact of source.bankOperations){
    const byId=current.bankOperations.find(f=>f.id===fact.id);
    const exact=byId??available.find(f=>!used.has(f.id)&&factFingerprint(f)===factFingerprint(fact));
    const tomb=current.tombstones.find(t=>t.entityType==='bankOperation'&&(t.entityId===fact.id||(t.factMatch&&possibleDuplicate(t.factMatch,fact))));
    if(tomb&&!restoreDeleted){plan.deleted++;continue;}
    if(tomb)plan.removeTombstones.push(tomb.id);
    if(exact){
      used.add(exact.id);mapping.facts.set(fact.id,exact.id);plan.skipped++;
      if(byId&&semantic(byId)!==semantic(fact)&&incoming.sourceVersion===2)plan.conflicts++;
      const oldEvent=current.accountingEvents.find(e=>e.bankOperationId===exact.id),newEvent=source.accountingEvents.find(e=>e.bankOperationId===fact.id)!;
      if(oldEvent){mapping.events.set(newEvent.id,oldEvent.id);
        const oldParts=current.allocations.filter(a=>a.eventId===oldEvent.id),usedParts=new Set<string>();
        for(const part of source.allocations.filter(a=>a.eventId===newEvent.id)){
          const logical=oldParts.find(a=>!usedParts.has(a.id)&&a.component===part.component&&a.amountMinor===part.amountMinor&&semantic({...a,eventId:''})===semantic({...part,eventId:''}));
          if(logical){mapping.parts.set(part.id,logical.id);usedParts.add(logical.id);}
          else if(incoming.sourceVersion===2)plan.conflicts++;
        }
      }
      continue;
    }
    // Unknown old fee/kind is a possible duplicate, never permission to add silently.
    if(current.bankOperations.some(f=>!used.has(f.id)&&possibleDuplicate(f,fact))){plan.conflicts++;plan.notices.push('Есть возможный дубль с неполной комиссией или видом маски. Текущие данные сохранены.');continue;}
    const event=source.accountingEvents.find(e=>e.bankOperationId===fact.id)!;
    const parts=source.allocations.filter(a=>a.eventId===event.id);
    const idCollision=current.accountingEvents.some(e=>e.id===event.id)||parts.some(a=>current.allocations.some(p=>p.id===a.id));
    if(idCollision){plan.conflicts++;continue;}
    if(!allowDeleted('event',event.id)||parts.some(a=>!allowDeleted('allocation',a.id)))continue;
    const copy=structuredClone(fact), eventCopy=structuredClone(event), partCopies=structuredClone(parts);
    mapping.facts.set(fact.id,copy.id);mapping.events.set(event.id,eventCopy.id);
    if(eventCopy.ruleId)eventCopy.ruleId=mapping.rules.get(eventCopy.ruleId)??eventCopy.ruleId;
    for(const part of partCopies){mapping.parts.set(part.id,part.id);if(part.ruleId)part.ruleId=mapping.rules.get(part.ruleId)??part.ruleId;remapDecision(part as unknown as Record<string,unknown>);}
    additions.bankOperations.push(copy);additions.accountingEvents.push(eventCopy);additions.allocations.push(...partCopies);plan.saved++;
  }
  for(const link of source.accountingLinks){
    const from=mapping.facts.get(link.fromOperationId),to=mapping.facts.get(link.toOperationId),allocationId=link.allocationId?mapping.parts.get(link.allocationId):null;
    if(!from||!to||(link.allocationId&&!allocationId)){dependencyConflict=true;continue;}
    const copy={...structuredClone(link),fromOperationId:from,toOperationId:to,allocationId:allocationId??null};
    const existing=current.accountingLinks.find(l=>l.id===link.id||semantic(l)===semantic(copy));
    if(existing){if(semantic(existing)!==semantic(copy)){plan.conflicts++;dependencyConflict=true;}continue;}
    if(!allowDeleted('link',link.id)){dependencyConflict=true;continue;}
    additions.accountingLinks.push(copy);
  }
  const activeByKind:Record<string,Set<string>>={bankOperation:new Set(current.bankOperations.map(f=>f.id)),event:new Set(current.accountingEvents.map(e=>e.id)),allocation:new Set(current.allocations.map(a=>a.id)),link:new Set(current.accountingLinks.map(l=>l.id)),rule:new Set(current.rules.map(r=>r.id)),directory:new Set(current.localDirectory.map(e=>e.id))};
  for(const t of source.tombstones){
    if(activeByKind[t.entityType]?.has(t.entityId)){plan.conflicts++;continue;}
    const existing=current.tombstones.find(e=>e.id===t.id);
    if(existing){if(semantic(existing)!==semantic(t))plan.conflicts++;continue;}
    additions.tombstones.push(structuredClone(t));
  }
  if(dependencyConflict){plan.additions=emptyGraph();plan.saved=0;plan.removeTombstones=[];plan.conflicts++;plan.notices.push('Зависимости конфликтуют. Набор не будет импортирован частично; сохранена текущая база.');return plan;}
  const combined=emptyGraph();for(const key of Object.keys(combined) as (keyof FinanceGraph)[])(combined[key] as unknown[])=[...current[key],...additions[key]];
  combined.tombstones=combined.tombstones.filter(t=>!plan.removeTombstones.includes(t.id));
  validateGraph(combined);
  return plan;
}
export async function restoreFinanceBackup(incoming:DecodedBackup,restoreDeleted=false,db:FinanceDB=financeDB){
  if(!db.isOpen())throw new Error('База не открыта');
  return db.transaction('rw',canonicalTables(db),async()=>{
    await assertCompatibility(db);
    const current=await readGraph(db), plan=planFinanceRestore(incoming,current,restoreDeleted);
    await db.tombstones.bulkDelete(plan.removeTombstones);
    for(const key of Object.keys(plan.additions) as (keyof FinanceGraph)[])await (db.table(key) as import('dexie').Table).bulkAdd(plan.additions[key]);
    const existing=((await db.meta.get('importedLegacyPending'))?.value??[]) as LegacyChange[];
    for(const c of plan.legacyPending)if(existing.some(e=>e.id===c.id&&stableJSON(e)!==stableJSON(c)))plan.conflicts++;
    await db.meta.put({key:'importedLegacyPending',value:[...existing,...plan.legacyPending.filter(c=>!existing.some(e=>e.id===c.id))]});
    if(usesLinkAccounting(plan.additions)||plan.additions.accountingEvents.some(e=>e.funding))await protectLinkAccounting(db);
    return plan;
  });
}
