import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDraft, toOperation } from '../src/domain.ts';
import { encodeBackup } from '../src/backup.ts';
import { FinanceDB, inspectDatabase, openFinanceDatabase, readGraph, legacyChanges, acknowledgeLegacyChange, readBackupState } from '../src/storage/database.ts';
import { bankFromDraft, analyticsStatus, possibleDuplicate, stamp, type Decision, type ClassificationRule, type DirectoryEntry, type BankOperation } from '../src/accounting/model.ts';
import { actionFromAllocations, actionForRule, applyAction, selectRule, validateRule, matchesRule, stableJSON } from '../src/classification/rules.ts';
import { intakeOperation, saveRule, deleteRule, deleteFinancialOperation, editFinancialOperation, saveDirectoryEntry } from '../src/storage/finance-service.ts';
import { encodeFinanceBackup, decodeFinanceBackup } from '../src/backup/format.ts';
import { decodeDirectoryImport, directoryImportPreview, importDirectory } from '../src/backup/directory.ts';
import { planFinanceRestore, restoreFinanceBackup } from '../src/backup/restore.ts';

const opened:Dexie[]=[];
after(async()=>{for(const d of opened){d.close();await Dexie.delete(d.name);}});
async function database(){const db=new FinanceDB(`synthetic-finance-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);return db;}
const draft=()=>({...emptyDraft(),date:'2026-12-18',time:'12:00',amount:'125,50',party:'Тестовый магазин',account:'*9012',accountKind:'card' as const});
const fact=()=>bankFromDraft(draft(),'text');
const expense:Decision={economicType:'expense',categoryId:'E04',priority:'unknown',regularity:'recurring',personal:'no',fundingSource:{state:'unknown',id:null,label:''},direction:'out'};
function rule(decision:Decision=expense):ClassificationRule{
 const t=new Date().toISOString();return{id:crypto.randomUUID(),version:1,name:'Синтетическое правило',enabled:true,confirmed:true,conditions:{party:'Тестовый магазин'},action:{principal:[{amountMinor:null,decision:structuredClone(decision)}]},createdAt:t,updatedAt:t};
}
async function auto(db:FinanceDB,op:BankOperation=fact(),deliveryId:string=crypto.randomUUID()){
 if(!await db.rules.count())await saveRule(rule(),undefined,db);
 return intakeOperation(op,{deliveryId,safeToAuto:true},db);
}
test('preflight leaves v1 intact; migration preserves every field and intentional duplicates without guessing',async()=>{
 const name=`synthetic-legacy-${crypto.randomUUID()}`;const old=new Dexie(name);opened.push(old);old.version(1).stores({operations:'id,date,createdAt'});await old.open();
 const a=toOperation(draft()),b={...toOperation(draft()),type:'income' as const};await old.table('operations').bulkAdd([a,b]);old.close();
 const inspection=await inspectDatabase(name);assert.equal(inspection.schemaVersion,1);assert.equal(inspection.migrated,false);assert.equal(inspection.legacy.length,2);
 const db=new FinanceDB(name);opened.push(db);await assert.rejects(openFinanceDatabase(db),/копии v1/);assert.equal((await inspectDatabase(name)).migrated,false);
 await openFinanceDatabase(db,true);const g=await readGraph(db);assert.equal(g.bankOperations.length,2);
 for(const before of [a,b]){const after=g.bankOperations.find(f=>f.id===before.id)!;assert.equal(after.party,before.party);assert.equal(after.amountMinor,before.amountMinor);assert.equal(after.createdAt,before.createdAt);assert.equal(after.updatedAt,before.updatedAt);assert.equal(after.accountKind,'unknown');assert.equal(after.feeMinor,null);}
 assert(g.allocations.every(a=>a.classificationStatus==='pending'&&a.economicType===null&&a.priority==='unknown'&&a.fundingSource.state==='unknown'));
 assert.deepEqual(await db.operations.toArray(),[a,b].sort((a,b)=>a.id.localeCompare(b.id)));
});
test('failure during migration rolls back schema and all records',async()=>{
 const name=`synthetic-failure-${crypto.randomUUID()}`,old=new Dexie(name);opened.push(old);old.version(1).stores({operations:'id,date,createdAt'});await old.open();const a=toOperation(draft());await old.table('operations').add(a);old.close();
 const broken=new FinanceDB(name,true);opened.push(broken);await assert.rejects(openFinanceDatabase(broken,true),/Synthetic migration failure/);
 const state=await inspectDatabase(name);assert.equal(state.schemaVersion,1);assert.equal(state.migrated,false);assert.deepEqual(state.legacy,[a]);
});
test('old Dexie client can only change the legacy snapshot; canonical data never follows silently',async()=>{
 const db=await database();const a=toOperation(draft());await db.operations.add(a);assert.equal((await readGraph(db)).bankOperations.length,0);
 let changes=await legacyChanges(db);assert.equal(changes[0].kind,'added');await acknowledgeLegacyChange(changes[0],db);assert.equal((await legacyChanges(db)).length,0);
 await db.operations.put({...a,party:'Старая правка'});changes=await legacyChanges(db);assert.equal(changes[0].kind,'changed');
 await db.operations.delete(a.id);assert.equal((await legacyChanges(db))[0].kind,'deleted');assert.equal((await readGraph(db)).bankOperations.length,0);
});
test('rules use exact aliases, AND conditions and priority; equal-priority conflicts never depend on row order',()=>{
 const op=fact(),general=rule(),specific={...rule({...expense,categoryId:'E07'}),conditions:{party:op.party!,bankType:op.bankType}};
 assert.equal(selectRule(op,[general,specific],[]).rule?.id,specific.id);
 const conflict=rule({...expense,categoryId:'E05'});assert(selectRule(op,[general,conflict],[]).conflict);assert(selectRule(op,[conflict,general],[]).conflict);
 assert.equal(matchesRule({...general,conditions:{party:'Тестовый'}},op,[]),false);
 const alias:DirectoryEntry={...stamp(),kind:'party_alias',label:'Синтетический алиас',enabled:true,confirmed:true,alias:op.party!,canonicalParty:'Общее тестовое имя',accountMask:null,accountKind:'unknown',owner:'unknown',role:'unknown',linkedAccountId:null};
 assert(matchesRule({...general,conditions:{party:'Общее тестовое имя'}},op,[alias]));assert(!matchesRule({...general,conditions:{party:'Общее тестовое имя'}},op,[{...alias,enabled:false}]));
 assert(validateRule({...general,conditions:{}}).length>0);
});
test('explicit unknown is distinct from a missing rule field; economic status is distinct from analytics',()=>{
 const op=fact(),complete=applyAction(op,rule().action,rule()),partial=applyAction(op,rule({economicType:'expense',categoryId:'E04'}).action,rule());
 assert.equal(complete.missing.length,0);assert.equal(complete.errors.length,0);assert.equal(analyticsStatus(complete.allocations[0]),'incomplete');
 assert(partial.missing.includes('Приоритетность'));assert(partial.missing.includes('Источник средств'));
 const salary=applyAction({...op,bankType:'incoming',direction:'in'},rule({economicType:'salary',direction:'in'}).action);
 assert.equal(salary.allocations[0].priority,'not_applicable');assert.equal(analyticsStatus(salary.allocations[0]),'not_applicable');
 const invalid=applyAction(op,rule({...expense,personal:'not_applicable'}).action);assert(invalid.errors.length>0);
});
test('automatic save requires a full unambiguous rule, valid facts, quality and no duplicate',async()=>{
 const db=await database(),op=fact();assert.equal((await intakeOperation(op,{deliveryId:'none',safeToAuto:true},db)).status,'review');
 const r=await saveRule(rule({economicType:'expense',categoryId:'E04'}),undefined,db);
 assert.equal((await intakeOperation(op,{deliveryId:'partial',safeToAuto:true},db)).status,'review');
 await saveRule({...r,action:rule().action},r.version,db);
 assert.equal((await intakeOperation(op,{deliveryId:'warnings',safeToAuto:false},db)).status,'review');
 assert.equal((await intakeOperation(op,{deliveryId:'valid',safeToAuto:true},db)).status,'saved');
 assert.equal((await intakeOperation(fact(),{deliveryId:'other-channel',safeToAuto:true},db)).status,'duplicate');
 assert.equal((await db.bankOperations.get(op.id))?.autoSaved,true);assert.equal(await db.operations.count(),0);
});
test('same delivery across two connections is atomic and never creates two operations',async()=>{
 const a=await database(),b=new FinanceDB(a.name);opened.push(b);await openFinanceDatabase(b);await saveRule(rule(),undefined,a);
 const results=await Promise.all([intakeOperation(fact(),{deliveryId:'same-delivery:0',safeToAuto:true},a),intakeOperation(fact(),{deliveryId:'same-delivery:0',safeToAuto:true},b)]);
 assert.equal(results.filter(r=>r.status==='saved').length,1);assert.equal(results.filter(r=>r.status==='replayed').length,1);assert.equal(await a.bankOperations.count(),1);
});
test('rules rechecked transactionally; rule edits and deletion never rewrite history',async()=>{
 const db=await database(),r=await saveRule(rule(),undefined,db);
 await saveRule({...r,action:rule({...expense,categoryId:'E05'}).action},r.version,db);
 assert.equal((await intakeOperation(fact(),{deliveryId:'stale',safeToAuto:true,expectedRule:{id:r.id,version:r.version}},db)).status,'review');
 const op=fact();await auto(db,op);const before=await readGraph(db);const current=(await db.rules.toArray())[0];await deleteRule(current.id,current.version,db);
 const after=await readGraph(db);assert.deepEqual(after.allocations,before.allocations);assert.equal(after.allocations[0].ruleId,current.id);assert.equal(await db.rules.count(),0);
});
test('fee and split principal are separate, integer-exact and atomically validated',async()=>{
 const db=await database(),op={...fact(),bankType:'transfer' as const,direction:'unknown' as const,feeMinor:125};
 const action={principal:[{amountMinor:5000,decision:expense},{amountMinor:7550,decision:{...expense,categoryId:'E06' as const,personal:'yes' as const}}],fee:{...expense,categoryId:'E01' as const}};
 const r={...rule(),conditions:{bankType:'transfer' as const,amountMinor:12550},action};assert.deepEqual(validateRule(r),[]);await saveRule(r,undefined,db);
 assert.equal((await intakeOperation(op,{deliveryId:'split',safeToAuto:true},db)).status,'saved');const g=await readGraph(db);
 assert.equal(g.allocations.filter(a=>a.component==='principal').reduce((n,a)=>n+a.amountMinor,0),12550);assert.equal(g.allocations.find(a=>a.component==='fee')?.amountMinor,125);
 const partial=applyAction(op,{...action,principal:[action.principal[0],{amountMinor:7550,decision:{direction:'out'}}]});assert.equal(partial.event.status,'partial');assert.equal(partial.errors.length,0);assert(partial.missing.length>0);
 const bad={...fact(),feeMinor:50};const invalidAction={...action,principal:[{...action.principal[0],amountMinor:5001},action.principal[1]]};await assert.rejects(intakeOperation(bad,{deliveryId:'bad',safeToAuto:true,manual:true,action:invalidAction,allowUnknown:true,allowDuplicate:true},db),/частей|Комиссия/);
 assert.equal(await db.bankOperations.count(),1);
});
test('legacy unknown mask and fee stop automatic duplicate, classification never changes fact identity',async()=>{
 const db=await database(),op={...fact(),accountKind:'unknown' as const,feeMinor:null};await intakeOperation(op,{deliveryId:'old',safeToAuto:false,manual:true,allowUnknown:true},db);
 const newer={...fact(),feeMinor:50};assert(possibleDuplicate(op,newer));await saveRule(rule(),undefined,db);
 assert.equal((await intakeOperation(newer,{deliveryId:'new',safeToAuto:true},db)).status,'duplicate');
});
test('undo survives restart, tombstones and receipts block replay and backup resurrection',async()=>{
 const db=await database(),op=fact();await auto(db,op,'undo-delivery');const before=decodeFinanceBackup(encodeFinanceBackup(await readGraph(db),[],'test'));
 await deleteFinancialOperation(op.id,1,true,db);db.close();await openFinanceDatabase(db);
 assert.equal((await intakeOperation(fact(),{deliveryId:'undo-delivery',safeToAuto:true},db)).status,'cancelled');
 assert.equal((await auto(db,fact(),'new-delivery')).status,'duplicate');
 assert.equal((await restoreFinanceBackup(before,false,db)).saved,0);assert.equal(await db.bankOperations.count(),0);
 const restored=await restoreFinanceBackup(before,true,db);assert.equal(restored.saved,1);assert.equal(await db.bankOperations.count(),1);
});
test('editing after auto blocks undo; concurrent stale edit cannot overwrite a later decision',async()=>{
 const db=await database(),op=fact();await auto(db,op);const action=rule({...expense,categoryId:'E05'}).action;
 await editFinancialOperation(op,1,action,{allowUnknown:true},db);
 await assert.rejects(editFinancialOperation(op,1,rule().action,{allowUnknown:true},db),/другом окне/);
 await assert.rejects(deleteFinancialOperation(op.id,2,true,db),/правки/);assert.equal((await readGraph(db)).allocations[0].categoryId,'E05');
});
test('JSON v2 round trip preserves independent fields and excludes transport receipts; v1 cannot reset later decisions',async()=>{
 const db=await database(),op=fact();const rich={...expense,priority:'priority' as const,regularity:'one_off' as const,personal:'yes' as const,object:'Тестовый объект',purpose:'Тестовое назначение',comment:'Синтетический комментарий',fundingSource:{state:'known' as const,id:null,label:'Тестовый источник'}};
 await saveRule(rule(rich),undefined,db);await auto(db,op);const graph=await readGraph(db);const text=encodeFinanceBackup(graph,[],'test');assert(!text.includes('receipt:'));
 const decoded=decodeFinanceBackup(text),other=await database();assert.equal((await restoreFinanceBackup(decoded,false,other)).saved,1);assert.deepEqual(await readGraph(other),graph);
 const legacy=toOperation({...draft(),id:op.id});legacy.id=op.id;const v1=decodeFinanceBackup(encodeBackup([legacy]));assert.equal((await restoreFinanceBackup(v1,false,other)).saved,0);assert.deepEqual((await readGraph(other)).allocations,graph.allocations);
});
test('backup matches equivalent different IDs one-to-one and preserves deliberate identical facts',async()=>{
 const source=await database(),target=await database();const a=fact(),b=fact();await auto(source,a);await intakeOperation(b,{deliveryId:'deliberate',safeToAuto:false,manual:true,action:rule().action,allowUnknown:true,allowDuplicate:true},source);
 const old=fact();await auto(target,old);const incoming=decodeFinanceBackup(encodeFinanceBackup(await readGraph(source),[],'test'));
 const first=await restoreFinanceBackup(incoming,false,target);assert.equal(first.saved,1);assert.equal(await target.bankOperations.count(),2);
 const second=await restoreFinanceBackup(incoming,false,target);assert.equal(second.saved,0);assert.equal(await target.bankOperations.count(),2);
});
test('backup rejects damaged links, nonconserving sums, secrets, unknown fields and future revisions before writes',async()=>{
 const db=await database();await auto(db);const encoded=encodeFinanceBackup(await readGraph(db),[],'test');
 for(const change of [(d:any)=>{d.schemaRevision=2;},(d:any)=>{d.allocations[0].amountMinor++;},(d:any)=>{d.bankOperations[0].rawSMS='private';},(d:any)=>{d.allocations[0].comment='Код подтверждения 123456';},(d:any)=>{d.accountingLinks=[{...stamp(),kind:'transfer',fromOperationId:'missing',toOperationId:d.bankOperations[0].id,allocationId:null,amountMinor:1,fromFactRevision:1,toFactRevision:1,confirmed:true}];}]){
  const d=JSON.parse(encoded);change(d);assert.throws(()=>decodeFinanceBackup(JSON.stringify(d)));assert.equal(await db.bankOperations.count(),1);
 }
});
test('local identifiers distinguish card/account, disable aliases, and persist role without personal seed data',async()=>{
 const db=await database();assert.equal(await db.localDirectory.count(),0);assert.equal(await db.rules.count(),0);
 const account:DirectoryEntry={...stamp(),kind:'account',label:'Тестовый счет',enabled:true,confirmed:true,accountMask:'*9012',accountKind:'account',owner:'own',role:'reserve',linkedAccountId:null,alias:'',canonicalParty:''};
 await saveDirectoryEntry(account,undefined,db);const card={...account,...stamp(),label:'Тестовая карта',accountKind:'card' as const,linkedAccountId:account.id};await saveDirectoryEntry(card,undefined,db);
 const r={...rule(),conditions:{accountId:account.id}};assert(!matchesRule(r,fact(),[account,card]));assert(matchesRule(r,{...fact(),accountKind:'account'},[account,card]));
 const copy=decodeFinanceBackup(encodeFinanceBackup(await readGraph(db),[],'test'));assert.equal(copy.snapshot.localDirectory.find(e=>e.id===account.id)?.role,'reserve');
});

test('migration refuses a changed legacy snapshot after the pre-migration download',async()=>{
 const name=`synthetic-race-${crypto.randomUUID()}`,old=new Dexie(name);opened.push(old);old.version(1).stores({operations:'id,date,createdAt'});await old.open();
 const op=toOperation(draft());await old.table('operations').add(op);const snapshot=(await inspectDatabase(name)).legacy;await old.table('operations').put({...op,party:'Более поздняя правка'});old.close();
 const db=new FinanceDB(name);opened.push(db);await assert.rejects(openFinanceDatabase(db,true,snapshot),/изменились/);assert.equal((await inspectDatabase(name)).schemaVersion,1);
});
test('future compatibility metadata stops all write services without partial changes',async()=>{
 const db=await database();await db.meta.put({key:'compatibility',value:{dataRevision:1,minClient:3,catalogRevision:1}});
 await assert.rejects(intakeOperation(fact(),{deliveryId:'future',safeToAuto:false,manual:true,allowUnknown:true},db),/новая версия/);
 await assert.rejects(saveRule(rule(),undefined,db),/новая версия/);assert.equal(await db.bankOperations.count(),0);assert.equal(await db.rules.count(),0);
});
test('possible duplicate tolerates OCR party/type differences but distinguishes known card and account',()=>{
 const a=fact(),b={...fact(),bankType:'sbp_payment' as const,party:'Тест0вый магазин'};assert(possibleDuplicate(a,b));assert(!possibleDuplicate(a,{...b,accountKind:'account'}));
 assert(!possibleDuplicate(a,{...b,bankType:'incoming'}));
});
test('stale deletion is rejected; surviving split parts retain IDs, new parts receive new IDs',async()=>{
 const db=await database(),op=fact();await auto(db,op);const original=(await readGraph(db)).allocations[0];
 const split={principal:[{amountMinor:5000,decision:expense,allocationId:original.id},{amountMinor:7550,decision:expense}]};await editFinancialOperation(op,1,split,{allowUnknown:true},db);
 await assert.rejects(deleteFinancialOperation(op.id,1,false,db),/изменена/);
 const graph=await readGraph(db),kept=graph.allocations.find(a=>a.id!==original.id)!;assert(graph.allocations.some(a=>a.id===original.id));
 const action=actionFromAllocations([kept]);assert.equal(action.principal[0].allocationId,kept.id);assert.equal(actionForRule(action).principal[0].allocationId,undefined);
 const current=(await db.bankOperations.get(op.id))!;await editFinancialOperation(current,2,action,{allowUnknown:true},db);
 const after=await readGraph(db);assert.equal(after.allocations.length,1);assert.equal(after.allocations[0].id,kept.id);assert(after.allocations[0].revision>1);assert(after.tombstones.some(t=>t.entityId===original.id));
 assert(!after.tombstones.some(t=>t.entityType==='allocation'&&t.entityId===kept.id));assert.doesNotThrow(()=>decodeFinanceBackup(encodeFinanceBackup(after,[],'test')));
});
test('deleted rules remain deleted on restore; historical rule snapshots stay valid',async()=>{
 const db=await database();await auto(db);const backup=decodeFinanceBackup(encodeFinanceBackup(await readGraph(db),[],'test'));const r=(await db.rules.toArray())[0];await deleteRule(r.id,r.version,db);
 const result=await restoreFinanceBackup(backup,false,db);assert.equal(await db.rules.count(),0);assert(result.deleted>0);assert.equal(await db.allocations.count(),1);
});
test('partial rules reject explicit contradictions and unresolved local references',()=>{
 for(const decision of [{...expense,categoryId:'SALARY' as const},{economicType:'salary' as const,categoryId:'E04' as const},{...expense,direction:'in' as const},{...expense,fundingSource:{state:'known' as const,id:'missing',label:'Тест'}}])assert(validateRule(rule(decision)).length>0);
 assert.deepEqual(validateRule(rule({economicType:'expense',categoryId:'E04'})),[]);
});
test('allocated transfer and possible terminal payment cannot both auto-save, in either arrival order',async()=>{
 const source={...fact(),bankType:'transfer' as const,direction:'unknown' as const};
 const payment={...fact(),date:'2026-12-19',time:'13:00',accountMask:'*3456'};
 const db=await database();await saveRule({...rule(),conditions:{bankType:'transfer'},action:rule().action},undefined,db);await saveRule({...rule(),conditions:{bankType:'payment'}},undefined,db);
 assert.equal((await intakeOperation(source,{deliveryId:'parent',safeToAuto:true},db)).status,'saved');assert.equal((await intakeOperation(payment,{deliveryId:'terminal',safeToAuto:true},db)).status,'duplicate');assert.equal(await db.bankOperations.count(),1);
 await intakeOperation(payment,{deliveryId:'deferred-terminal',safeToAuto:false,manual:true,allowUnknown:true},db);
 await assert.rejects(editFinancialOperation(payment,1,rule().action,{allowUnknown:true},db),/повторный учет/);
 assert.equal((await db.bankOperations.get(payment.id))?.revision,1);
 const reverse=await database();await saveRule({...rule(),conditions:{bankType:'transfer'}},undefined,reverse);await saveRule({...rule(),conditions:{bankType:'payment'}},undefined,reverse);
 assert.equal((await intakeOperation(payment,{deliveryId:'terminal',safeToAuto:true},reverse)).status,'saved');assert.equal((await intakeOperation(source,{deliveryId:'parent',safeToAuto:true},reverse)).status,'duplicate');assert.equal(await reverse.bankOperations.count(),1);
});

test('local directory import previews, validates references and never duplicates entries',async()=>{
 const db=await database();const account:DirectoryEntry={...stamp(),kind:'account',label:'Синтетический счет',enabled:true,confirmed:true,accountMask:'*3456',accountKind:'account',owner:'own',role:'reserve',linkedAccountId:null,alias:'',canonicalParty:''};
 const card={...account,...stamp(),label:'Синтетическая карта',accountKind:'card' as const,accountMask:'*9012',linkedAccountId:account.id};
 const entries=decodeDirectoryImport(JSON.stringify({format:'home-finances-directory',version:1,entries:[card,account]}),[]);assert.equal(directoryImportPreview(entries,[]).added,2);
 assert.equal((await importDirectory(entries,db)).added,2);assert.equal((await importDirectory(entries,db)).added,0);assert.equal(await db.localDirectory.count(),2);
 assert.throws(()=>decodeDirectoryImport(JSON.stringify({format:'home-finances-directory',version:1,entries:[{...card,linkedAccountId:'missing'}]}),[]));
 await assert.rejects(saveDirectoryEntry({...account,confirmed:false},1,db),/подтвержденным счетом/);
 await db.meta.put({key:'compatibility',value:{dataRevision:1,minClient:3}});await assert.rejects(importDirectory([],db),/новая версия/);
});
test('backup snapshot retains unresolved old-client changes and reconciliation clears the chosen snapshot',async()=>{
 const db=await database();await auto(db);const legacy=toOperation(draft());await db.operations.add(legacy);
 const snapshot=await readBackupState(db);assert.equal(snapshot.graph.bankOperations.length,1);assert.equal(snapshot.legacyPending.length,1);
 const decoded=decodeFinanceBackup(encodeFinanceBackup(snapshot.graph,snapshot.legacyPending,'test'));const target=await database();await restoreFinanceBackup(decoded,false,target);
 assert.equal((await readBackupState(target)).legacyPending.length,1);await acknowledgeLegacyChange(decoded.snapshot.legacyPending[0],target);assert.equal((await readBackupState(target)).legacyPending.length,0);
});
test('restore refuses the entire dependency set when an account identity conflicts',async()=>{
 const source=await database(),target=await database();const account:DirectoryEntry={...stamp(),kind:'account',label:'Синтетический счет',enabled:true,confirmed:true,accountMask:'*3456',accountKind:'account',owner:'own',role:'reserve',linkedAccountId:null,alias:'',canonicalParty:''};
 const card={...account,...stamp(),label:'Синтетическая карта',accountKind:'card' as const,accountMask:'*9012',linkedAccountId:account.id};await saveDirectoryEntry(account,undefined,source);await saveDirectoryEntry(card,undefined,source);await auto(source);
 await saveDirectoryEntry({...account,accountMask:'*4567'},undefined,target);const before=await readGraph(target);const backup=decodeFinanceBackup(encodeFinanceBackup(await readGraph(source),[],'test'));const result=await restoreFinanceBackup(backup,false,target);
 assert(result.notices.some(n=>n.includes('частично')));assert.equal(result.saved,0);assert.deepEqual(await readGraph(target),before);
});

test('review queue counts facts once, separates pending classification and explicit unknown analytics',async()=>{
 const {reviewQueue}=await import('../src/accounting/review.ts');const db=await database();
 const a=fact();const pending=await intakeOperation(a,{deliveryId:'queue-pending',safeToAuto:false,manual:true,allowUnknown:true},db);
 const b=fact();b.time='12:01';await intakeOperation(b,{deliveryId:'queue-analytics',safeToAuto:false,manual:true,action:{principal:[{amountMinor:5000,decision:expense},{amountMinor:7550,decision:expense}]}},db);
 const graph=await readGraph(db);const incoming={...draft(),id:'unsaved-draft'};
 const queue=reviewQueue(graph,[incoming],{});assert.equal(queue.classification.length,1);assert.equal(queue.analytics.length,1);assert.equal(queue.total,3);
 const repeated=reviewQueue(graph,[incoming],{[incoming.id]:{status:'saved',operationId:pending.operationId,reasons:[]}});assert.equal(repeated.intake.length,0);assert.equal(repeated.total,2);
 const cancelled=reviewQueue(graph,[incoming],{[incoming.id]:{status:'cancelled',reasons:[]}});assert.equal(cancelled.total,2);
});
