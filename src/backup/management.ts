import { usesLinkAccounting } from '../accounting/links.ts';
import { emptyGraph, type FinanceGraph, type LegacyChange } from '../accounting/model.ts';
import { stableJSON } from '../classification/rules.ts';
import { assertCompatibility, canonicalTables, financeDB, readBackupState, protectLinkAccounting, type FinanceDB } from '../storage/database.ts';
import { decodeFinanceBackup, encodeFinanceBackup, MAX_V2_BACKUP_SIZE } from './format.ts';

export type DataScope = 'database'|'directory'|'rules'|'operations';
export const scopeLabels:Record<DataScope,string>={database:'Вся база',directory:'Справочники',rules:'Правила',operations:'Операции'};
export const dataCounts=(g:FinanceGraph)=>({operations:g.bankOperations.length,directory:g.localDirectory.length,rules:g.rules.length});
export function exportSection(scope:Exclude<DataScope,'operations'>,graph:FinanceGraph,legacyPending:LegacyChange[],appVersion:string){
 if(scope==='database')return encodeFinanceBackup(graph,legacyPending,appVersion);
 return JSON.stringify(scope==='directory'?{format:'home-finances-directory',version:1,entries:graph.localDirectory}:{format:'home-finances-rules',version:1,rules:graph.rules},null,2);
}
function validate(graph:FinanceGraph,legacyPending:LegacyChange[]=[]){
 return decodeFinanceBackup(encodeFinanceBackup(graph,legacyPending,'data-management')).snapshot;
}
// Validate the resulting graph, including references from sections that are kept.
export function replacementGraph(scope:DataScope,text:string|undefined,current:FinanceGraph){
 let graph=structuredClone(current),legacyPending:LegacyChange[]=[];
 const removed=scope==='database'?['bankOperation','event','allocation','link','directory','rule']:scope==='operations'?['bankOperation','event','allocation','link']:scope==='directory'?['directory']:['rule'];
 graph.tombstones=graph.tombstones.filter(t=>!removed.includes(t.entityType));
 if(text!==undefined){
  if(new TextEncoder().encode(text).length>MAX_V2_BACKUP_SIZE)throw new Error('Файл больше 32 МБ');
  if(scope==='database'){
   const decoded=decodeFinanceBackup(text).snapshot;
   graph=Object.fromEntries(Object.keys(emptyGraph()).map(k=>[k,decoded[k as keyof FinanceGraph]])) as unknown as FinanceGraph;
   legacyPending=decoded.legacyPending;
  }else{
   if(scope==='operations')throw new Error('Для операций доступна только очистка');
   if(new TextEncoder().encode(text).length>8*1024*1024)throw new Error('Файл раздела больше 8 МБ');
   let data;try{data=JSON.parse(text);}catch{throw new Error('Некорректный JSON');}
   const field=scope==='directory'?'entries':'rules',format=scope==='directory'?'home-finances-directory':'home-finances-rules';
   if(!data||data.format!==format||data.version!==1||!Array.isArray(data[field])||Object.keys(data).some(k=>!['format','version',field].includes(k)))throw new Error(`Нужен JSON ${format} версии 1`);
   if(scope==='directory')graph.localDirectory=data.entries;else graph.rules=data.rules;
  }
 }else if(scope==='database')graph=emptyGraph();
 else if(scope==='directory')graph.localDirectory=[];
 else if(scope==='rules')graph.rules=[];
 else{graph.bankOperations=[];graph.accountingEvents=[];graph.allocations=[];graph.accountingLinks=[];}
 try{validate(graph,legacyPending);}catch(e){if(scope==='directory')throw new Error(`Справочники не изменены: ${(e as Error).message}. Проверьте связи с операциями и правилами.`);throw e;}
 return {graph,legacyPending};
}
async function snapshot(db:FinanceDB){return {state:await readBackupState(db),meta:await db.meta.toArray(),legacy:await db.operations.toArray()};}
export interface DataPlan {scope:DataScope;kind:'replace'|'clear';text?:string;fingerprint:string;before:ReturnType<typeof dataCounts>;after:ReturnType<typeof dataCounts>}
export async function prepareDataChange(scope:DataScope,text?:string,db:FinanceDB=financeDB):Promise<DataPlan>{
 return db.transaction('r',[...canonicalTables(db),db.operations],async()=>{
  await assertCompatibility(db);const current=await snapshot(db);
  const next=replacementGraph(scope,text,current.state.graph);
  return {scope,kind:text===undefined?'clear':'replace',text,fingerprint:stableJSON(current),before:dataCounts(current.state.graph),after:dataCounts(next.graph)};
 });
}
export async function commitDataChange(plan:DataPlan,db:FinanceDB=financeDB){
 return db.transaction('rw',[...canonicalTables(db),db.operations],async()=>{
  await assertCompatibility(db);const current=await snapshot(db);
  if(stableJSON(current)!==plan.fingerprint)throw new Error('Данные изменились в другом окне. Повторите действие и проверьте новый состав.');
  const next=replacementGraph(plan.scope,plan.text,current.state.graph);
  const sections=plan.scope==='database'?Object.keys(emptyGraph()):plan.scope==='directory'?['localDirectory','tombstones']:plan.scope==='rules'?['rules','tombstones']:['bankOperations','accountingEvents','allocations','accountingLinks','tombstones'];
  for(const name of sections){const key=name as keyof FinanceGraph;const table=db.table(name);await table.clear();await table.bulkPut(next.graph[key]);}
  if(plan.scope==='database'||plan.scope==='operations'){
   // Old receipts/baselines must never point into the replaced operation set.
   const meta=await db.meta.toArray();
   const operationKeys=['legacyBaseline','importedLegacyPending','migration'];
   await db.meta.bulkDelete(meta.filter(m=>m.key!=='compatibility'&&(plan.scope==='database'||m.key.startsWith('receipt:')||operationKeys.includes(m.key))).map(m=>m.key));
   await db.operations.clear();
   await db.meta.bulkPut([{key:'legacyBaseline',value:[]},{key:'importedLegacyPending',value:plan.scope==='database'?next.legacyPending:[]}]);
  }
  if(usesLinkAccounting(next.graph)||next.graph.accountingEvents.some(e=>e.funding))await protectLinkAccounting(db);
  return dataCounts(next.graph);
 });
}
export async function exportData(scope:Exclude<DataScope,'operations'>,appVersion:string,db:FinanceDB=financeDB){
 const state=await readBackupState(db);return exportSection(scope,state.graph,state.legacyPending,appVersion);
}
export function snapshotSize(graph:FinanceGraph,legacyPending:LegacyChange[],appVersion:string){
 return new TextEncoder().encode(exportSection('database',graph,legacyPending,appVersion)).length;
}
