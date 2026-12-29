import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import Dexie from 'dexie';
import {FinanceDB,openFinanceDatabase,readGraph} from '../src/storage/database.ts';
import {bankFromDraft,type ClassificationRule} from '../src/accounting/model.ts';
import {emptyDraft} from '../src/domain.ts';
import {intakeOperation,saveRule} from '../src/storage/finance-service.ts';
import {savedEntry,undoSaved} from '../src/save-feedback.ts';
import {expense} from './report-fixture.ts';
const opened:FinanceDB[]=[];after(async()=>{for(const db of opened){db.close();await Dexie.delete(db.name);}});
async function database(){const db=new FinanceDB(`synthetic-feedback-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);return db;}
const fact=(time='12:00')=>bankFromDraft({...emptyDraft(),date:'2026-12-29',time,amount:'125,50',party:'Синтетический магазин',account:'*9001',accountKind:'card',bankType:'payment'},'manual');
function rule():ClassificationRule{const t=new Date().toISOString();return {id:crypto.randomUUID(),version:1,name:'Синтетическое правило',conditions:{party:'Синтетический магазин',bankType:'payment'},action:{principal:[{amountMinor:null,decision:expense}]},enabled:true,confirmed:true,createdAt:t,updatedAt:t};}
for(const mode of ['manual','automatic','with-rule'] as const)test(`toast undo ${mode}: removes the fact, keeps rule, cancels receipt and blocks reintake`,async()=>{
 const db=await database(),r=rule(),op=fact();if(mode==='automatic')await saveRule(r,undefined,db);
 const result=await intakeOperation(op,{deliveryId:'same',safeToAuto:mode==='automatic',manual:mode!=='automatic',action:mode==='automatic'?undefined:r.action,...(mode==='with-rule'?{rememberRule:r,expectedRules:'[]'}:{})},db);
 assert.equal(result.status,'saved');const entry=savedEntry(await readGraph(db),op.id);assert.equal(entry.party,'Синтетический магазин');assert.equal(entry.category,'Продукты');assert.equal(entry.priority,'Обязательные');assert.equal(entry.automatic,mode==='automatic');
 await undoSaved([entry],db);const graph=await readGraph(db);assert.equal(graph.bankOperations.length,0);assert.equal(graph.accountingEvents.length,0);assert.equal(graph.allocations.length,0);assert.equal(graph.rules.length,mode==='manual'?0:1);assert.equal(((await db.meta.get('receipt:same'))?.value as {state:string}).state,'cancelled');assert((await db.tombstones.toArray()).some(t=>t.entityId===op.id));
 assert.equal((await intakeOperation(op,{deliveryId:'same',safeToAuto:true},db)).status,'cancelled');
});
test('batch undo is atomic if one fact changed; event-only and pre-capture changes are also rejected',async()=>{
 const db=await database(),r=rule(),ops=[fact(),fact('13:00')];for(const [i,op] of ops.entries())await intakeOperation(op,{deliveryId:`batch:${i}`,manual:true,safeToAuto:false,action:r.action},db);
 const graph=await readGraph(db),entries=ops.map(op=>savedEntry(graph,op.id));const event=graph.accountingEvents.find(e=>e.bankOperationId===ops[1].id)!;
 await db.accountingEvents.update(event.id,{revision:2});await assert.rejects(undoSaved(entries,db),/изменилась/);assert.equal(await db.bankOperations.count(),2);assert.equal(await db.tombstones.count(),0);
 const late=savedEntry(await readGraph(db),ops[1].id);await assert.rejects(undoSaved([late],db),/изменилась/);
 await db.accountingEvents.put(event);await undoSaved(entries,db);assert.equal(await db.bankOperations.count(),0);
});
test('a later deletion-service failure rolls the entire batch back',async()=>{
 const db=await database(),r=rule(),ops=[fact(),fact('13:00')];for(const [i,op] of ops.entries())await intakeOperation(op,{deliveryId:`batch:${i}`,manual:true,safeToAuto:false,action:r.action},db);
 const graph=await readGraph(db),entries=ops.map(op=>savedEntry(graph,op.id));const fail=(key:string)=>{if(key===ops[1].id)throw new Error('Synthetic undo failure');};db.bankOperations.hook('deleting',fail);
 await assert.rejects(undoSaved(entries,db),/Synthetic/);db.bankOperations.hook('deleting').unsubscribe(fail);assert.equal(await db.bankOperations.count(),2);assert.equal(await db.tombstones.count(),0);assert.equal(((await db.meta.get('receipt:batch:0'))?.value as {state:string}).state,'saved');
 await undoSaved(entries,db);assert.equal(await db.bankOperations.count(),0);
});

test('non-expense toast shows the economic purpose without irrelevant expense priority',async()=>{
 const db=await database(),op={...fact(),bankType:'incoming' as const,direction:'in' as const};const result=await intakeOperation(op,{deliveryId:'salary',manual:true,safeToAuto:false,action:{principal:[{amountMinor:null,decision:{economicType:'salary',direction:'in'}}]}},db);assert.equal(result.status,'saved');const entry=savedEntry(await readGraph(db),op.id);assert.equal(entry.category,'Зарплата');assert.equal(entry.priority,'');
});
