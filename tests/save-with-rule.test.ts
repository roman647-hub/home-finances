import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import Dexie from 'dexie';
import {FinanceDB,openFinanceDatabase,readGraph} from '../src/storage/database.ts';
import {bankFromDraft,type ClassificationRule} from '../src/accounting/model.ts';
import {emptyDraft} from '../src/domain.ts';
import {intakeOperation,saveRule} from '../src/storage/finance-service.ts';
import {stableJSON} from '../src/classification/rules.ts';
import {expense} from './report-fixture.ts';
const opened:FinanceDB[]=[];after(async()=>{for(const db of opened){db.close();await Dexie.delete(db.name);}});
async function database(){const db=new FinanceDB(`synthetic-save-rule-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);return db;}
const fact=()=>bankFromDraft({...emptyDraft(),date:'2026-12-29',time:'12:00',amount:'125,50',party:'Синтетический магазин',account:'*9001',accountKind:'card',bankType:'payment'},'manual');
function rule():ClassificationRule{const t=new Date().toISOString();return {id:crypto.randomUUID(),version:1,name:'Синтетический магазин',conditions:{party:'Синтетический магазин',bankType:'payment'},action:{principal:[{amountMinor:null,decision:expense}]},enabled:true,confirmed:true,createdAt:t,updatedAt:t};}
test('one transaction saves operation and simple rule; retry/reparse never duplicates and new amounts/cards auto apply',async()=>{
 const db=await database(),op=fact(),r=rule(),options={deliveryId:'same-delivery',safeToAuto:false,manual:true,action:r.action,rememberRule:r,expectedRules:'[]'};const saved=await intakeOperation(op,options,db);assert.equal(saved.status,'saved');assert.equal(saved.ruleSaved,true);assert.equal((await intakeOperation(op,options,db)).status,'replayed');let g=await readGraph(db);assert.equal(g.rules.length,1);assert.equal(g.bankOperations.length,1);assert.equal(g.allocations[0].fundingSource.state,'unknown');const next={...fact(),amountMinor:30000,accountMask:'*9002',time:'13:00'};assert.equal((await intakeOperation(next,{deliveryId:'next-delivery',safeToAuto:true},db)).status,'saved');g=await readGraph(db);assert.equal(g.rules.length,1);assert(g.bankOperations.find(f=>f.id===next.id)?.autoSaved);
});
test('conflict or stale rules reject both records, while saving operation without rule remains possible',async()=>{
 const db=await database(),r=rule();await saveRule({...r,id:'existing',action:{principal:[{amountMinor:null,decision:{...expense,categoryId:'E05'}}]}},undefined,db);const before=await readGraph(db),op=fact(),options={deliveryId:'x',safeToAuto:false,manual:true,action:r.action,rememberRule:r};await assert.rejects(intakeOperation(op,{...options,expectedRules:'[]'},db),/изменились/);await assert.rejects(intakeOperation(op,{...options,expectedRules:stableJSON(before.rules)},db),/Конфликт/);assert.deepEqual(await readGraph(db),before);assert.equal((await intakeOperation(op,{deliveryId:'x',safeToAuto:false,manual:true,action:r.action},db)).status,'saved');assert.equal((await readGraph(db)).rules.length,1);
});
test('failure after rule insertion rolls back rule, operation, allocations and receipt together',async()=>{
 const db=await database(),r=rule(),op=fact(),fail=()=>{throw new Error('Synthetic operation write failure');};db.bankOperations.hook('creating',fail);await assert.rejects(intakeOperation(op,{deliveryId:'x',safeToAuto:false,manual:true,action:r.action,rememberRule:r,expectedRules:'[]'},db),/Synthetic/);db.bankOperations.hook('creating').unsubscribe(fail);assert.equal((await readGraph(db)).rules.length,0);assert.equal((await readGraph(db)).bankOperations.length,0);assert.equal(await db.meta.get('receipt:x'),undefined);assert.equal((await intakeOperation(op,{deliveryId:'x',safeToAuto:false,manual:true,action:r.action,rememberRule:r,expectedRules:'[]'},db)).status,'saved');
});
test('possible duplicate and incomplete action never commit an orphan rule; salary or broad conditions are rejected',async()=>{
 const db=await database(),r=rule(),op=fact();await intakeOperation(op,{deliveryId:'a',manual:true,safeToAuto:false,allowUnknown:true},db);assert.equal((await intakeOperation(fact(),{deliveryId:'b',manual:true,safeToAuto:false,action:r.action,rememberRule:r,expectedRules:'[]'},db)).status,'duplicate');assert.equal((await readGraph(db)).rules.length,0);
 const other={...fact(),time:'14:00'},partial=rule();partial.action.principal[0].decision={economicType:'expense',categoryId:'E04'};assert.equal((await intakeOperation(other,{deliveryId:'c',manual:true,safeToAuto:false,action:partial.action,rememberRule:partial,expectedRules:'[]'},db)).status,'review');assert.equal((await readGraph(db)).rules.length,0);
 const broad=rule();broad.conditions={};await assert.rejects(intakeOperation(other,{deliveryId:'d',manual:true,safeToAuto:false,action:broad.action,rememberRule:broad,expectedRules:'[]'},db),/расширенный/);
});
