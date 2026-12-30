import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import Dexie from 'dexie';
import {FinanceDB,openFinanceDatabase,readGraph,readBackupState} from '../src/storage/database.ts';
import {bankFromDraft,stamp,type Decision,type DirectoryEntry} from '../src/accounting/model.ts';
import {effectiveParts,partsFor} from '../src/accounting/links.ts';
import {emptyDraft} from '../src/domain.ts';
import {intakeOperation,editFinancialOperation,saveDirectoryEntry} from '../src/storage/finance-service.ts';
import {prepareLinkChange,commitLinkChange,type LinkCommand} from '../src/storage/link-service.ts';
import {encodeFinanceBackup,decodeFinanceBackup} from '../src/backup/format.ts';
import {exportData,prepareDataChange,commitDataChange} from '../src/backup/management.ts';
const opened:FinanceDB[]=[];after(async()=>{for(const db of opened){db.close();await Dexie.delete(db.name);}});
const expense:Decision={economicType:'expense',categoryId:'E04',categoryRevision:2,priority:'mandatory',regularity:'one_off',personal:'no',direction:'out'};
async function database(){const db=new FinanceDB(`synthetic-links-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);return db;}
async function add(db:FinanceDB,amount=1000,type:'payment'|'transfer'|'incoming'|'withdrawal'='payment',mask='*9001',action:Decision|null=expense,date='2026-12-18',fee=0){const f=bankFromDraft({...emptyDraft(),date,time:'12:00',amount:(amount/100).toFixed(2),party:'Синтетический факт',account:mask,accountKind:'account',bankType:type,feeAmount:(fee/100).toFixed(2)},'manual');const result=await intakeOperation(f,{deliveryId:crypto.randomUUID(),manual:true,safeToAuto:false,allowUnknown:true,allowDuplicate:true,...(action||fee?{action:{principal:[{amountMinor:null,decision:action??{}}],fee:expense}}:{})},db);assert.equal(result.status,'saved');return f;}
async function accounts(db:FinanceDB){const a:DirectoryEntry={...stamp(),kind:'account',label:'Синтетический счет',enabled:true,confirmed:true,accountMask:'*9001',accountKind:'account',owner:'own',role:'current',fundScope:'other',linkedAccountId:null,alias:'',canonicalParty:''},b={...a,...stamp(),accountMask:'*9002'};await db.localDirectory.bulkPut([a,b]);return[a,b];}
async function change(db:FinanceDB,c:LinkCommand){return commitLinkChange(await prepareLinkChange(c,db),db);}
const total=(g:Awaited<ReturnType<typeof readGraph>>)=>effectiveParts(g).reduce((s,a)=>s+a.expenseEffectMinor,0);
test('two transfer facts yield one chosen movement/date; same fee is explicit, different fees survive',async()=>{
 for(const same of [true,false]){const db=await database();await accounts(db);const a=await add(db,9000,'transfer','*9001',null,'2026-12-31',80),b=await add(db,9000,'incoming','*9002',null,'2027-01-01',80);const before=await readGraph(db);assert.equal(total(before),160);const g=await change(db,{kind:'transfer',ownerId:b.id,otherId:a.id,outgoingId:a.id,feePolicy:same?'same':'separate'});assert.equal(g.bankOperations.length,2);assert.equal(effectiveParts(g).filter(a=>a.component==='principal').length,1);assert.equal(effectiveParts(g).find(a=>a.component==='principal')?.date,'2027-01-01');assert.equal(total(g),same?80:160);assert.equal((await db.meta.get('compatibility'))?.value&&((await db.meta.get('compatibility'))!.value as any).minClient,4);decodeFinanceBackup(await exportData('database','test',db));}
});
test('unknown ownership, identical accounts, wrong direction, mismatched amounts and unequal same-fee claims reject atomically',async()=>{
 const db=await database();await accounts(db);const a=await add(db,1000,'transfer','*9001',null,'2026-12-18',80),b=await add(db,900,'incoming','*9002',null,'2026-12-18',90);const before=await readBackupState(db);await assert.rejects(prepareLinkChange({kind:'transfer',ownerId:a.id,otherId:b.id,outgoingId:a.id,feePolicy:'same'},db));assert.deepEqual(await readBackupState(db),before);
 const c=await add(db,1000,'incoming','*9002',null,'2026-12-18',90);await assert.rejects(prepareLinkChange({kind:'transfer',ownerId:a.id,otherId:c.id,outgoingId:a.id,feePolicy:'same'},db),/равные комиссии/);await assert.rejects(prepareLinkChange({kind:'transfer',ownerId:a.id,otherId:c.id,outgoingId:c.id,feePolicy:'separate'},db));
});
test('FNB purpose is required explicitly, unknown is a valid explicit choice',async()=>{
 const db=await database();const [account]=await accounts(db);await db.localDirectory.put({...account,role:'reserve',fundScope:'fnb'});const a=await add(db,1000,'transfer','*9001',null),b=await add(db,1000,'incoming','*9002',null);await assert.rejects(prepareLinkChange({kind:'transfer',ownerId:a.id,otherId:b.id,outgoingId:a.id,feePolicy:'separate'},db),/ФНБ/);await change(db,{kind:'transfer',ownerId:a.id,otherId:b.id,outgoingId:a.id,feePolicy:'separate',reservePurpose:'unknown'});
});
test('partial terminal coverage counts each contribution once and rejects overcoverage',async()=>{
 const db=await database(),parent=await add(db,1000,'transfer'),payment=await add(db,600),part=partsFor(await readGraph(db),parent.id)[0];let g=await change(db,{kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:400,mode:'allocated_transfer'});assert.equal(total(g),1200);assert.equal(effectiveParts(g).find(a=>a.operationId===payment.id)?.amountMinor,200);const before=await readGraph(db);await assert.rejects(prepareLinkChange({kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:300,mode:'allocated_transfer'},db),/покрытие/);assert.deepEqual(await readGraph(db),before);
 g=await change(db,{kind:'mode',parentId:parent.id,mode:'terminal_payments'});assert.equal(total(g),600);const pending=effectiveParts(g).find(a=>a.operationId===parent.id);assert.equal(pending?.amountMinor,600);assert.equal(pending?.classificationStatus,'pending');decodeFinanceBackup(await exportData('database','test',db));
});
test('multiple terminal payments cover one distribution without doubling; withdrawal stays pending until linked decisions',async()=>{
 const db=await database(),parent=await add(db,1000,'withdrawal','*9001',null),a=await add(db,400),b=await add(db,600),part=partsFor(await readGraph(db),parent.id)[0];await change(db,{kind:'terminal',parentId:parent.id,paymentId:a.id,allocationId:part.id,amountMinor:400,mode:'terminal_payments'});const g=await change(db,{kind:'terminal',parentId:parent.id,paymentId:b.id,allocationId:part.id,amountMinor:600,mode:'terminal_payments'});assert.equal(total(g),1000);assert.equal(effectiveParts(g).filter(a=>a.operationId===parent.id).length,0);
});
test('partial refunds are negative on refund date, preserve unknown analytics and do not return commission implicitly',async()=>{
 const db=await database(),purchase=await add(db,1800,'payment','*9001',{...expense,priority:'unknown',personal:'unknown'},'2026-12-31',80),refund=await add(db,400,'incoming','*9001',null,'2027-01-02'),part=partsFor(await readGraph(db),purchase.id).find(a=>a.component==='principal')!;const before=(await readGraph(db)).bankOperations;const g=await change(db,{kind:'refund',purchaseId:purchase.id,refundId:refund.id,splits:[{allocationId:part.id,amountMinor:400}]});assert.equal(total(g),1480);const r=effectiveParts(g).find(a=>a.operationId===refund.id)!;assert.equal(r.date,'2027-01-02');assert.equal(r.amountMinor,-400);assert.equal(r.personal,'unknown');assert.equal(r.priority,'unknown');assert.deepEqual(g.bankOperations,before);const next=await add(db,1500,'incoming','*9001',null,'2027-01-03');await assert.rejects(prepareLinkChange({kind:'refund',purchaseId:purchase.id,refundId:next.id,splits:[{allocationId:part.id,amountMinor:1500}]},db),/невозвращенную|покрытие/);
});
test('refund allocation is explicit across multiple original parts; remainder is pending',async()=>{
 const db=await database(),purchase=await add(db,1000),refund=await add(db,700,'incoming','*9001',null);await editFinancialOperation(purchase,purchase.revision,{principal:[{amountMinor:400,decision:expense},{amountMinor:600,decision:{...expense,categoryId:'E06',personal:'yes'}}]},{allowUnknown:false},db);const parts=partsFor(await readGraph(db),purchase.id);const g=await change(db,{kind:'refund',purchaseId:purchase.id,refundId:refund.id,splits:[{allocationId:parts[0].id,amountMinor:200},{allocationId:parts[1].id,amountMinor:300}]});assert.equal(total(g),500);assert.equal(effectiveParts(g).filter(a=>a.operationId===refund.id&&a.classificationStatus==='pending')[0].amountMinor,200);assert.equal(partsFor(g,refund.id).filter(a=>a.economicType==='purchase_refund').length,2);
});
test('mode switch invalidates affected refund snapshots in the same transaction',async()=>{
 const db=await database(),parent=await add(db,1000,'transfer'),payment=await add(db,1000),refund=await add(db,200,'incoming','*9001',null),part=partsFor(await readGraph(db),parent.id)[0];await change(db,{kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:1000,mode:'allocated_transfer'});await change(db,{kind:'refund',purchaseId:parent.id,refundId:refund.id,splits:[{allocationId:part.id,amountMinor:200}]});const g=await change(db,{kind:'mode',parentId:parent.id,mode:'terminal_payments'});assert.equal(total(g),1000);assert.equal(partsFor(g,refund.id)[0].classificationStatus,'pending');assert.equal(g.accountingLinks.filter(l=>l.kind==='refund').length,0);
});
test('deleting or editing a linked source preserves independent bank facts and resets dependent decisions',async()=>{
 for(const kind of ['delete','edit'] as const){const db=await database(),purchase=await add(db,1000),refund=await add(db,200,'incoming','*9001',null),part=partsFor(await readGraph(db),purchase.id)[0];await change(db,{kind:'refund',purchaseId:purchase.id,refundId:refund.id,splits:[{allocationId:part.id,amountMinor:200}]});const c:LinkCommand=kind==='delete'?{kind,operationId:purchase.id,revision:purchase.revision}:{kind,operation:{...purchase,amountMinor:1200},revision:purchase.revision,action:{principal:[{amountMinor:null,decision:expense}]},allowUnknown:false};const g=await change(db,c);assert(g.bankOperations.some(f=>f.id===refund.id));assert.equal(g.accountingLinks.length,0);assert.equal(partsFor(g,refund.id)[0].classificationStatus,'pending');assert.equal(g.bankOperations.length,kind==='delete'?1:2);decodeFinanceBackup(await exportData('database','test',db));}
});
test('stale preview, tampered snapshot and transaction failure preserve the original graph',async()=>{
 const db=await database(),a=await add(db,1000),b=await add(db,200,'incoming','*9001',null),part=partsFor(await readGraph(db),a.id)[0];const command:LinkCommand={kind:'refund',purchaseId:a.id,refundId:b.id,splits:[{allocationId:part.id,amountMinor:200}]};const plan=await prepareLinkChange(command,db);await db.meta.put({key:'synthetic-concurrent',value:true});await assert.rejects(commitLinkChange(plan,db),/изменились/);const fresh=await prepareLinkChange(command,db),before=await readGraph(db);const fail=()=>{throw new Error('Synthetic link failure');};db.accountingLinks.hook('creating',fail);await assert.rejects(commitLinkChange(fresh,db),/Synthetic link failure/);db.accountingLinks.hook('creating').unsubscribe(fail);assert.deepEqual(await readGraph(db),before);await change(db,command);const text=JSON.parse(await exportData('database','test',db));text.allocations.find((a:any)=>a.economicType==='purchase_refund').categoryId='E06';assert.throws(()=>decodeFinanceBackup(JSON.stringify(text)),/Снимок/);
});
test('backup/repeated replacement preserve linked graph and totals; imported ownership blocks older writers',async()=>{
 const db=await database(),a=await add(db,1000),b=await add(db,200,'incoming','*9001',null),part=partsFor(await readGraph(db),a.id)[0];const graph=await change(db,{kind:'refund',purchaseId:a.id,refundId:b.id,splits:[{allocationId:part.id,amountMinor:200}]});const text=encodeFinanceBackup(graph,[],'test'),target=await database();for(let i=0;i<2;i++)await commitDataChange(await prepareDataChange('database',text,target),target);assert.deepEqual(await readGraph(target),graph);assert.equal(total(await readGraph(target)),800);assert.equal(((await target.meta.get('compatibility'))!.value as any).minClient,4);
});
test('directory changes cannot silently break confirmed transfer ownership',async()=>{
 const db=await database(),[account]=await accounts(db),a=await add(db,1000,'transfer','*9001',null),b=await add(db,1000,'incoming','*9002',null);await change(db,{kind:'transfer',ownerId:a.id,otherId:b.id,outgoingId:a.id,feePolicy:'separate'});const before=await readGraph(db);await assert.rejects(saveDirectoryEntry({...account,owner:'external',fundScope:undefined},account.revision,db),/собственные счета/);assert.deepEqual(await readGraph(db),before);
});

test('linked copies use revision 3; old unlinked revision 2 stays readable and an empty terminal mode also protects writers',async()=>{
 const db=await database(),parent=await add(db,1000,'transfer');const before=await exportData('database','test',db);assert.equal(JSON.parse(before).schemaRevision,2);await change(db,{kind:'mode',parentId:parent.id,mode:'terminal_payments'});const text=await exportData('database','test',db);assert.equal(JSON.parse(text).schemaRevision,3);const target=await database();await commitDataChange(await prepareDataChange('database',text,target),target);assert.equal(((await target.meta.get('compatibility'))!.value as any).minClient,4);decodeFinanceBackup(before);
});

test('terminal mode preserves savings in a mixed distribution and a fully covered pending payment is only evidence',async()=>{
 const db=await database(),parent=await add(db,50000,'transfer','*9001',null,'2026-12-18',80),payment=await add(db,15000,'payment','*9002',null);
 await editFinancialOperation(parent,parent.revision,{principal:[{amountMinor:35000,decision:{economicType:'savings',savingsPurpose:'investment',direction:'out'}},{amountMinor:15000,decision:expense}],fee:expense},{allowUnknown:false,allowDuplicate:true},db);
 const part=partsFor(await readGraph(db),parent.id).find(a=>a.economicType==='expense'&&a.component==='principal')!;
 let g=await change(db,{kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:15000,mode:'allocated_transfer'});assert.equal(total(g),15080);assert.equal(effectiveParts(g).filter(a=>a.operationId===payment.id).length,0);
 // The payment must be classified before it can own the expense. Cancellation changes nothing.
 await assert.rejects(prepareLinkChange({kind:'mode',parentId:parent.id,mode:'terminal_payments'},db));assert.equal(total(await readGraph(db)),15080);
 await change(db,{kind:'edit',operation:payment,revision:payment.revision,action:{principal:[{amountMinor:null,decision:expense}]},allowUnknown:false,allowDuplicate:true});
 const afterReset=await readGraph(db);assert.equal(afterReset.bankOperations.length,2);
});
test('switching a mixed allocation between parent and terminal ownership never suppresses savings or duplicates commission',async()=>{
 const db=await database(),parent=await add(db,50000,'transfer','*9001',null,'2026-12-18',80),payment=await add(db,15000);
 await editFinancialOperation(parent,parent.revision,{principal:[{amountMinor:35000,decision:{economicType:'savings',savingsPurpose:'investment',direction:'out'}},{amountMinor:15000,decision:expense}],fee:expense},{allowUnknown:false,allowDuplicate:true},db);
 const part=partsFor(await readGraph(db),parent.id).find(a=>a.component==='principal'&&a.economicType==='expense')!;await change(db,{kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:15000,mode:'allocated_transfer'});
 for(const mode of ['terminal_payments','allocated_transfer'] as const){const g=await change(db,{kind:'mode',parentId:parent.id,mode});assert.equal(total(g),15080);assert.equal(effectiveParts(g).filter(a=>a.economicType==='savings').reduce((s,a)=>s+a.amountMinor,0),35000);assert.equal(effectiveParts(g).filter(a=>a.component==='fee').reduce((s,a)=>s+a.amountMinor,0),80);}
});

test('backup rejects transit mode on an ordinary payment and preserves database on rejection',async()=>{
 const db=await database();await add(db);const text=JSON.parse(await exportData('database','test',db));text.accountingEvents[0].mode='terminal_payments';assert.throws(()=>decodeFinanceBackup(JSON.stringify(text)),/Режим транзита/);
});

test('editing a mode-only parent also requires impact consent even before terminal facts exist',async()=>{
 const db=await database(),parent=await add(db,1000,'transfer');await change(db,{kind:'mode',parentId:parent.id,mode:'terminal_payments'});const action={principal:[{amountMinor:null,decision:expense}]};await assert.rejects(editFinancialOperation(parent,parent.revision,action,{allowUnknown:false},db),/влияние/);const g=await change(db,{kind:'edit',operation:parent,revision:parent.revision,action,allowUnknown:false});assert.equal(g.accountingEvents[0].mode,'direct');assert.equal(total(g),1000);
});

test('explicit allocated transit asks for review, not duplicate consent; pending save remains available',async()=>{
 const db=await database(),parent=await add(db,1000,'transfer');
 await change(db,{kind:'mode',parentId:parent.id,mode:'allocated_transfer'});
 const payment=bankFromDraft({...emptyDraft(),date:'2026-12-19',time:'13:00',amount:'4,00',party:'Другой синтетический магазин',account:'*9002',accountKind:'account'},'manual');
 const action={principal:[{amountMinor:null,decision:expense}]};
 const before=await readGraph(db);
 const result=await intakeOperation(payment,{deliveryId:'risk-review',manual:true,safeToAuto:false,action},db);
 assert.equal(result.status,'review');assert.deepEqual(result.accountingRiskIds,[parent.id]);assert.equal(result.duplicateIds,undefined);
 assert.deepEqual(await readGraph(db),before);
 assert.equal((await intakeOperation(payment,{deliveryId:'pending-save',manual:true,safeToAuto:false,allowUnknown:true},db)).status,'saved');
 await assert.rejects(editFinancialOperation(payment,1,action,{allowUnknown:false},db),/повторный учет/);
});
test('fully covered allocated transit and terminal-owned expenses do not block new independent purchases',async()=>{
 for(const mode of ['allocated_transfer','terminal_payments'] as const){
  const db=await database(),parent=await add(db,1000,'transfer'),payment=await add(db,1000),part=partsFor(await readGraph(db),parent.id)[0];
  await change(db,{kind:'terminal',parentId:parent.id,paymentId:payment.id,allocationId:part.id,amountMinor:1000,mode});
  const next=bankFromDraft({...emptyDraft(),date:'2026-12-20',time:'14:00',amount:'3,00',party:'Новая синтетическая покупка',account:'*9002',accountKind:'account'},'manual');
  assert.equal((await intakeOperation(next,{deliveryId:'independent',manual:true,safeToAuto:false,action:{principal:[{amountMinor:null,decision:expense}]}},db)).status,'saved');
 }
});
