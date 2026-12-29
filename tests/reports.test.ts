import 'fake-indexeddb/auto';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import {emptyGraph,categories, type FinanceGraph} from '../src/accounting/model.ts';
import {report,project,sum} from '../src/reports/projection.ts';
import {periodBounds,shiftPeriod,intervals} from '../src/reports/period.ts';
import {exportCSV,CSV_COLUMNS,csvText} from '../src/reports/csv.ts';
import {decodeFinanceBackup,encodeFinanceBackup} from '../src/backup/format.ts';
import {FinanceDB,openFinanceDatabase,readGraph} from '../src/storage/database.ts';
import {confirmFunding,fundingCandidate} from '../src/reports/funding.ts';
import {stableJSON} from '../src/classification/rules.ts';
import {commitDataChange,prepareDataChange} from '../src/backup/management.ts';
import {saveDirectoryEntry,editFinancialOperation} from '../src/storage/finance-service.ts';
import {prepareLinkChange,commitLinkChange} from '../src/storage/link-service.ts';
import {expense,reportFixture,addPartFact,syntheticAccounts} from './report-fixture.ts';
const opened:FinanceDB[]=[];after(async()=>{for(const db of opened){db.close();await Dexie.delete(db.name);}});
async function database(g:FinanceGraph=emptyGraph()){const db=new FinanceDB(`synthetic-report-${crypto.randomUUID()}`);opened.push(db);await openFinanceDatabase(db);await commitDataChange(await prepareDataChange('database',encodeFinanceBackup(g,[],'test'),db),db);return db;}
test('inclusive calendar periods validate leap days, invalid ranges, boundaries and navigation without timezone conversion',()=>{
 assert.deepEqual(periodBounds({kind:'month',value:'2024-02'}),{from:'2024-02-01',to:'2024-02-29'});assert.deepEqual(periodBounds({kind:'year',value:'2026'}),{from:'2026-01-01',to:'2026-12-31'});
 assert.deepEqual(shiftPeriod({kind:'day',value:'2024-03-01'},-1),{kind:'day',value:'2024-02-29'});assert.deepEqual(shiftPeriod({kind:'month',value:'2026-12'},1),{kind:'month',value:'2027-01'});
 for(const p of [{kind:'day',value:'2026-02-29'},{kind:'month',value:'2026-13'},{kind:'range',from:'2026-03-02',to:'2026-03-01'}] as const)assert.throws(()=>periodBounds(p));
 const g=emptyGraph();addPartFact(g,'a',100,'2026-12-01');addPartFact(g,'b',200,'2026-12-31');addPartFact(g,'c',300,'2027-01-01');assert.equal(report(g,{kind:'month',value:'2026-12'}).total,300);
});
test('dynamics switches exactly at 62 days and 36 affected months, fills gaps and clips boundary bins',()=>{
 assert.equal(intervals({from:'2026-01-01',to:'2026-03-03'}).scale,'day');assert.equal(intervals({from:'2026-01-01',to:'2026-03-04'}).scale,'month');assert.equal(intervals({from:'2024-01-31',to:'2026-12-01'}).scale,'month');const years=intervals({from:'2024-01-31',to:'2027-01-01'});assert.equal(years.scale,'year');assert.equal(years.items[0].from,'2024-01-31');assert.equal(years.items.at(-1)?.to,'2027-01-01');
});
test('mixed 43000 allocation contributes 13000 expense and 3000 personal; evidence never adds a second row',()=>{
 const g=reportFixture(),r=report(g,{kind:'day',value:'2026-12-18'});assert.equal(r.total,1300000);assert.equal(r.personal[0].amount,300000);assert.equal(r.savings[0].amount,3000000);assert.equal(project(g,{kind:'day',value:'2026-12-19'}).length,0);assert.equal(new Set(r.rows.map(a=>a.id)).size,r.rows.length);decodeFinanceBackup(encodeFinanceBackup(g,[],'test'));
});
test('all 14 categories and independent analytics groups reconcile; unknown source does not reduce required completeness',()=>{
 const g=emptyGraph();for(const [i,categoryId] of Object.keys(categories).entries())addPartFact(g,`cat${i}`,100+i,'2026-12-18','payment',[{amount:100+i,decision:{...expense,categoryId:categoryId as keyof typeof categories,priority:i%3===0?'unknown':i%3===1?'mandatory':'additional',regularity:i%2?'recurring':'one_off',personal:i%2?'yes':'no'}}]);
 const r=report(g,{kind:'all'});assert.equal(r.categories.length,14);for(const group of [r.categories,r.priority,r.regularity,r.personal])assert.equal(sum(group.map(g=>g.amount)),r.total);assert.equal(r.completeness.find(c=>c.key==='regularity')?.knownCount,14);assert.equal(r.completeness.find(c=>c.key==='all')?.knownCount,9);assert.equal(sum(r.dynamics.items.map(g=>g.amount)),r.total);
});
test('cross-period refund is negative on refund date, no salary, no positive completeness denominator; empty period headers only',()=>{
 const g=reportFixture(),r=report(g,{kind:'month',value:'2027-01'});assert.equal(r.total,-400);assert.equal(r.salary,0);assert.equal(r.completeness[0].baseCount,0);assert.equal(r.rows[0].amountMinor,-400);assert(r.rows[0].relatedAllocationIds.includes('synthetic-purchase-part-0'));assert.equal(sum(r.priority.map(g=>g.amount)),-400);
 const empty=report(g,{kind:'year',value:'2020'});assert.equal(exportCSV(empty.rows),'\uFEFF'+CSV_COLUMNS.join(';')+'\r\n');assert.equal(empty.total,0);
});
test('pending direction totals remain separate even when classified expense analytics are 100%',()=>{
 const r=report(reportFixture(),{kind:'day',value:'2026-12-28'});assert.equal(r.salary,12000000);assert.equal(r.pending[0].amount,1234);assert.equal(r.pending[0].count,1);assert.equal(r.total,0);
});
test('zero and negative net expenses never divide; refund shares are not clipped and overflow rejects',()=>{
 const g=reportFixture();addPartFact(g,'tiny',100,'2027-01-03');const r=report(g,{kind:'month',value:'2027-01'});assert.equal(r.total,-300);assert.equal(r.dynamics.items.length,31);assert.equal(sum(r.dynamics.items.map(x=>x.amount)),-300);assert.throws(()=>sum([Number.MAX_SAFE_INTEGER,1]),/точность/);
});
test('CSV preserves signs and Cyrillic quoting; formula starts and fullwidth variants are protected only in text',()=>{
 for(const prefix of ['=','+','-','@','＝','＋','－','＠',' \t='])assert(csvText(prefix+'SUM(1)').startsWith('"\t'));
 assert.equal(csvText('\t\r\nplain'),'"\\t\\r\\nplain"');const csv=exportCSV(project(reportFixture(),{kind:'all'}));assert(csv.startsWith('\uFEFF'));assert(csv.includes('"Кириллица; ""кавычки""\nновая строка"'));assert(csv.includes('-4,00;-400;-400;0'));assert(!csv.includes('sep=;'));
});
test('FNB requires explicit confirmation, survives role change and round-trip/repeated import, sets old-client barrier',async()=>{
 const g=emptyGraph(),[from,to]=syntheticAccounts(g);addPartFact(g,'funding',10000,'2026-12-18','transfer',[{amount:10000,decision:{economicType:'internal_transfer',fromAccountId:from.id,toAccountId:to.id,direction:'out',reservePurpose:'personal'}}],80);const e=g.accountingEvents[0];assert.equal(report(g,{kind:'all'}).funding[0].amount,0);const db=await database(g);await confirmFunding(e.id,'personal',stableJSON(await readGraph(db)),false,db);let stored=await readGraph(db);assert.equal(report(stored,{kind:'all'}).funding[0].amount,10000);assert.equal(report(stored,{kind:'all'}).total,80);assert.equal((await db.meta.get('compatibility'))!.value&&((await db.meta.get('compatibility'))!.value as any).minClient,5);
 await saveDirectoryEntry({...from,fundScope:'other'},from.revision,db);stored=await readGraph(db);assert.equal(report(stored,{kind:'all'}).funding[0].amount,10000);const text=encodeFinanceBackup(stored,[],'test');assert.equal(JSON.parse(text).schemaRevision,4);const target=await database();for(let i=0;i<2;i++)await commitDataChange(await prepareDataChange('database',text,target),target);assert.deepEqual(await readGraph(target),stored);assert.equal(((await target.meta.get('compatibility'))!.value as any).minClient,5);
 const legacy=JSON.parse(text);legacy.schemaRevision=3;assert.throws(()=>decodeFinanceBackup(JSON.stringify(legacy)),/ревизии 4/);
});
test('FNB stale confirmation and write failure roll back; linked impact reset removes funding snapshot explicitly',async()=>{
 const g=emptyGraph(),[from,to]=syntheticAccounts(g);const fact=addPartFact(g,'funding',10000,'2026-12-18','transfer',[{amount:10000,decision:{economicType:'internal_transfer',fromAccountId:from.id,toAccountId:to.id,direction:'out',reservePurpose:'unknown'}}]);const db=await database(g),fingerprint=stableJSON(g);await db.localDirectory.update(to.id,{label:'Changed'});await assert.rejects(confirmFunding(g.accountingEvents[0].id,'unknown',fingerprint,false,db),/изменились/);const current=await readGraph(db),fail=()=>{throw new Error('Synthetic funding failure');};db.accountingEvents.hook('updating',fail);await assert.rejects(confirmFunding(g.accountingEvents[0].id,'unknown',stableJSON(current),false,db),/Synthetic/);db.accountingEvents.hook('updating').unsubscribe(fail);assert.deepEqual(await readGraph(db),current);await confirmFunding(g.accountingEvents[0].id,'unknown',stableJSON(current),false,db);await assert.rejects(editFinancialOperation(fact,1,{principal:[{amountMinor:null,decision:expense}]},{allowUnknown:false},db),/влияние/);await commitLinkChange(await prepareLinkChange({kind:'edit',operation:fact,revision:1,action:{principal:[{amountMinor:null,decision:expense}]},allowUnknown:false},db),db);assert.equal((await readGraph(db)).accountingEvents[0].funding,undefined);
});
test('unknown FNB perimeter and transfers inside fund are never inferred as financing',()=>{const g=emptyGraph(),[from,to]=syntheticAccounts(g);addPartFact(g,'x',100,'2026-12-18','transfer',[{amount:100,decision:{economicType:'internal_transfer',fromAccountId:from.id,toAccountId:to.id,direction:'out',reservePurpose:'unknown'}}]);from.fundScope='unknown';assert.throws(()=>fundingCandidate(g,g.accountingEvents[0].id,'unknown'));from.fundScope='fnb';to.fundScope='fnb';assert.throws(()=>fundingCandidate(g,g.accountingEvents[0].id,'unknown'));});
test('all savings purposes stay separate from consumption; capital return and unknown directions are not salary',()=>{const g=emptyGraph();for(const [i,purpose] of ['investment','pension','insurance','unknown'].entries())addPartFact(g,`save${i}`,100,'2026-12-18','transfer',[{amount:100,decision:{economicType:'savings',savingsPurpose:purpose as any,direction:'out'}}]);addPartFact(g,'capital',500,'2026-12-18','incoming',[{amount:500,decision:{economicType:'capital_return',direction:'in'}}]);addPartFact(g,'unknown',700,'2026-12-18','transfer',[{amount:700,decision:{}}]);const r=report(g,{kind:'all'});assert.deepEqual(r.savings.map(s=>s.amount),[100,100,100,100]);assert.equal(r.total,0);assert.equal(r.salary,0);assert.equal(r.pending.find(p=>p.key==='unknown')?.amount,700);assert(r.rows.filter(r=>r.economicType&&r.economicType!=='expense').every(r=>r.priority==='not_applicable'));});
test('paired FNB movement uses the selected owner date once, excludes commission and does not turn a later purchase into funding',async()=>{
 const g=emptyGraph(),[from,to]=syntheticAccounts(g);const a=addPartFact(g,'outgoing',10000,'2026-12-31','transfer',[{amount:10000,decision:{}}],80),b=addPartFact(g,'incoming',10000,'2027-01-01','incoming',[{amount:10000,decision:{direction:'in'}}],80);b.accountMask='*9002';const db=await database(g);await commitLinkChange(await prepareLinkChange({kind:'transfer',ownerId:b.id,otherId:a.id,outgoingId:a.id,feePolicy:'same',reservePurpose:'personal'},db),db);let stored=await readGraph(db);await confirmFunding(stored.accountingEvents.find(e=>e.bankOperationId===b.id)!.id,'personal',stableJSON(stored),false,db);stored=await readGraph(db);assert.equal(report(stored,{kind:'month',value:'2026-12'}).funding[0].amount,0);assert.equal(report(stored,{kind:'month',value:'2027-01'}).funding[0].amount,10000);assert.equal(report(stored,{kind:'all'}).total,80);addPartFact(stored,'later-purchase',3000,'2027-01-02');assert.equal(report(stored,{kind:'all'}).funding[0].amount,10000);assert.equal(report(stored,{kind:'all'}).total,3080);
});
test('terminal mode changes expense date and leaves savings unchanged in report and CSV',async()=>{const db=await database(reportFixture()),g=await readGraph(db),parent=g.bankOperations.find(f=>f.id==='synthetic-mixed')!;await commitLinkChange(await prepareLinkChange({kind:'mode',parentId:parent.id,mode:'terminal_payments'},db),db);const next=await readGraph(db);assert.equal(report(next,{kind:'day',value:'2026-12-18'}).total,0);assert.equal(report(next,{kind:'day',value:'2026-12-19'}).total,300000);assert.equal(report(next,{kind:'day',value:'2026-12-18'}).pending.find(p=>p.key==='out')?.amount,1000000);assert.equal(report(next,{kind:'day',value:'2026-12-18'}).savings[0].amount,3000000);});
