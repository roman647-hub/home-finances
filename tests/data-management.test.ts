import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import Dexie from 'dexie';
import { emptyDraft } from '../src/domain.ts';
import { bankFromDraft, categories, emptyGraph, stamp, type ClassificationRule, type DirectoryEntry } from '../src/accounting/model.ts';
import { FinanceDB, openFinanceDatabase, readBackupState, readGraph } from '../src/storage/database.ts';
import { intakeOperation } from '../src/storage/finance-service.ts';
import { decodeFinanceBackup, encodeFinanceBackup } from '../src/backup/format.ts';
import { commitDataChange, exportData, exportSection, prepareDataChange, replacementGraph, snapshotSize, type DataScope } from '../src/backup/management.ts';
const opened:FinanceDB[]=[];
after(async()=>{for(const db of opened){db.close();await Dexie.delete(db.name);}});
const directory:DirectoryEntry={...stamp('synthetic-account'),kind:'account',label:'Синтетический счет',enabled:true,confirmed:true,accountMask:'*9012',accountKind:'account',owner:'own',role:'current',linkedAccountId:null,alias:'',canonicalParty:''};
const rule:ClassificationRule={id:'synthetic-rule',version:1,name:'Синтетическое правило',enabled:true,confirmed:true,conditions:{party:'Синтетический магазин'},action:{principal:[{amountMinor:null,decision:{economicType:'expense',categoryId:'E04',priority:'mandatory',regularity:'one_off',personal:'no',fundingSource:{state:'known',id:directory.id,label:directory.label},direction:'out'}}]},createdAt:directory.createdAt,updatedAt:directory.updatedAt};
async function database(seed=true){const db=new FinanceDB(`synthetic-management-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);if(seed){await db.localDirectory.put(directory);await db.rules.put(rule);const fact=bankFromDraft({...emptyDraft(),date:'2026-12-18',time:'12:00',amount:'125,50',party:'Синтетический магазин',account:'*9012',accountKind:'account'},'text');assert.equal((await intakeOperation(fact,{deliveryId:'synthetic-delivery',safeToAuto:true},db)).status,'saved');}return db;}
const state=async(db:FinanceDB)=>({snapshot:await readBackupState(db),meta:await db.meta.toArray(),legacy:await db.operations.toArray()});
test('all three exports decode and repeated replacements do not duplicate data',async()=>{
 const db=await database();for(const scope of ['database','directory','rules'] as const){const text=await exportData(scope,'test',db);if(scope==='database')decodeFinanceBackup(text);const before=await readGraph(db);for(let i=0;i<2;i++)await commitDataChange(await prepareDataChange(scope,text,db),db);assert.deepEqual(await readGraph(db),before);}
});
test('full replacement validates only the incoming graph and deletes rows absent from it',async()=>{
 const db=await database();const graph=emptyGraph();graph.localDirectory=[{...directory,id:'another-synthetic-account',accountMask:'*9090'}];const text=encodeFinanceBackup(graph,[],'test');await commitDataChange(await prepareDataChange('database',text,db),db);assert.deepEqual(await readGraph(db),graph);assert.deepEqual((await db.meta.toArray()).filter(m=>m.key.startsWith('receipt:')),[]);assert.deepEqual(await db.operations.toArray(),[]);
});
test('rules replacement and removal keep decisions and historical rule references readable',async()=>{
 const db=await database(),before=await readGraph(db);assert.equal(before.allocations[0].ruleId,rule.id);await commitDataChange(await prepareDataChange('rules',exportSection('rules',{...before,rules:[]},[],'test'),db),db);const after=await readGraph(db);assert.deepEqual(after.allocations,before.allocations);assert.deepEqual(after.accountingEvents,before.accountingEvents);assert.deepEqual(after.localDirectory,before.localDirectory);decodeFinanceBackup(await exportData('database','test',db));
});
test('directory replacement and clearing reject dangling references without changing any state',async()=>{
 const db=await database(),before=await state(db);for(const text of [undefined,JSON.stringify({format:'home-finances-directory',version:1,entries:[]})]){await assert.rejects(prepareDataChange('directory',text,db),/Справочники не изменены/);assert.deepEqual(await state(db),before);}
});
test('directory replacement may use new IDs when nothing kept refers to them; preserves operations and rules',async()=>{
 const db=await database(false);await db.localDirectory.put(directory);const before=await readGraph(db),entry={...directory,id:'new-synthetic-account'};await commitDataChange(await prepareDataChange('directory',JSON.stringify({format:'home-finances-directory',version:1,entries:[entry]}),db),db);const after=await readGraph(db);assert.deepEqual(after.localDirectory,[entry]);assert.deepEqual(after.rules,before.rules);assert.deepEqual(after.bankOperations,before.bankOperations);
});
test('each clear scope has exact boundaries; built-in categories survive',async()=>{
 for(const scope of ['database','operations','rules','directory'] as DataScope[]){const db=await database(scope!=='directory');if(scope==='directory')await db.localDirectory.put(directory);await db.meta.put({key:'synthetic-unrelated-setting',value:'keep'});const before=await readGraph(db);await commitDataChange(await prepareDataChange(scope,undefined,db),db);const after=await readGraph(db);assert.equal(after.bankOperations.length,scope==='database'||scope==='operations'?0:before.bankOperations.length);assert.equal(after.rules.length,scope==='database'||scope==='rules'?0:before.rules.length);assert.equal(after.localDirectory.length,scope==='database'||scope==='directory'?0:before.localDirectory.length);assert.equal(Object.keys(categories).length,14);decodeFinanceBackup(await exportData('database','test',db));if(scope==='operations'){assert.equal((await db.meta.toArray()).filter(m=>m.key.startsWith('receipt:')).length,0);assert.equal((await db.meta.get('synthetic-unrelated-setting'))?.value,'keep');}}
});
test('invalid JSON, type, version, duplicate IDs, amounts and references leave database unchanged',async()=>{
 const db=await database(),before=await state(db),backup=JSON.parse(await exportData('database','test',db));const invalids:[DataScope,string][]=[['database','{'],['rules',JSON.stringify({format:'home-finances-directory',version:1,entries:[]})],['rules',JSON.stringify({format:'home-finances-rules',version:9,rules:[]})],['directory',JSON.stringify({format:'home-finances-directory',version:1,entries:[directory,directory]})],['rules',JSON.stringify({format:'home-finances-rules',version:1,rules:[{...rule,conditions:{accountId:'missing'}}]})]];const broken=structuredClone(backup);broken.allocations[0].amountMinor++;invalids.push(['database',JSON.stringify(broken)]);for(const [scope,text] of invalids){await assert.rejects(prepareDataChange(scope,text,db));assert.deepEqual(await state(db),before);}
});
test('preview is read-only and a concurrent change rejects stale confirmation, including metadata writes',async()=>{
 const db=await database(),before=await state(db),plan=await prepareDataChange('database',undefined,db);assert.deepEqual(await state(db),before);await db.meta.put({key:'receipt:concurrent',value:{state:'cancelled',expiresAt:Date.now()+1000,operationId:'synthetic'}});const changed=await state(db);await assert.rejects(commitDataChange(plan,db),/изменились/);assert.deepEqual(await state(db),changed);
});
test('a transaction failure after table clearing rolls the entire replacement back',async()=>{
 const db=await database(),text=await exportData('database','test',db),plan=await prepareDataChange('database',text,db),before=await state(db);const fail=()=>{throw new Error('Synthetic write failure');};db.rules.hook('creating',fail);await assert.rejects(commitDataChange(plan,db),/Synthetic write failure/);db.rules.hook('creating').unsubscribe(fail);assert.deepEqual(await state(db),before);
});
test('partial changes preserve intake receipts; restored full snapshots still reject repeated SMS',async()=>{
 const db=await database(),fact=(await readGraph(db)).bankOperations[0],receipts=(await db.meta.toArray()).filter(m=>m.key.startsWith('receipt:'));const text=await exportData('database','test',db);await commitDataChange(await prepareDataChange('rules',undefined,db),db);assert.deepEqual((await db.meta.toArray()).filter(m=>m.key.startsWith('receipt:')),receipts);await commitDataChange(await prepareDataChange('database',text,db),db);assert.equal((await intakeOperation({...fact,id:'synthetic-repeat'},{deliveryId:'new-channel',safeToAuto:true},db)).status,'duplicate');assert.equal(await db.bankOperations.count(),1);
});
test('size is the UTF-8 full backup length and updates after data changes',async()=>{
 const db=await database(),s=await readBackupState(db);assert.equal(snapshotSize(s.graph,s.legacyPending,'test'),new TextEncoder().encode(exportSection('database',s.graph,s.legacyPending,'test')).length);assert(snapshotSize(s.graph,[],'test')>snapshotSize(emptyGraph(),[],'test'));assert.throws(()=>replacementGraph('operations','{}',emptyGraph()));
});
