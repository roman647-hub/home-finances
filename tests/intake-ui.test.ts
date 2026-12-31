import {test} from 'node:test';
import assert from 'node:assert/strict';
import {emptyDraft} from '../src/domain.ts';
import {localCalendarDate,fillMissingGroupDate,patchIntakeDraft,lastSavedOperation} from '../src/intake-ui.ts';
import {emptyGraph} from '../src/accounting/model.ts';
import {addPartFact} from './report-fixture.ts';

test('today/yesterday use local calendar components at click time across year, month and leap day',()=>{
 for(const [now,today,yesterday] of [[new Date(2027,0,1,0,1),'2027-01-01','2026-12-31'],[new Date(2028,2,1,0,1),'2028-03-01','2028-02-29'],[new Date(2027,2,1,0,1),'2027-03-01','2027-02-28']] as const){assert.equal(localCalendarDate(0,now),today);assert.equal(localCalendarDate(-1,now),yesterday);}
});
test('group date fills only missing/invalid dates and keeps time, IDs, confirmed dates and other groups intact',()=>{
 const missing={...emptyDraft(),time:'23:58',group:'synthetic',allowDuplicate:true},dated={...missing,id:'synthetic-dated',date:'2026-12-20'},other={...missing,id:'synthetic-other',group:'other'};
 const result=fillMissingGroupDate([missing,dated,other],'synthetic','2027-01-01');assert.equal(result[0].date,'2027-01-01');assert.equal(result[0].time,'23:58');assert.equal(result[0].id,missing.id);assert.equal(result[0].allowDuplicate,false);assert.equal(result[1],dated);assert.equal(result[2],other);assert.equal(missing.date,'');assert.equal(fillMissingGroupDate(result,'synthetic','2027-01-02')[0],result[0]);
 assert.equal(fillMissingGroupDate(result,'synthetic','bad'),result);
});
test('changing any bank field revokes duplicate consent, selection and unrelated UI patches do not',()=>{
 const draft={...emptyDraft(),date:'2026-12-30',allowDuplicate:true};
 for(const patch of [{date:'2026-12-31'},{time:'23:00'},{amount:'12'},{party:'Синтетический магазин'},{account:'*9002'},{bankType:'transfer' as const}])assert.equal(patchIntakeDraft(draft,patch).allowDuplicate,false);
 assert.equal(patchIntakeDraft(draft,{date:draft.date}).allowDuplicate,true);assert.equal(patchIntakeDraft(draft,{selected:false}).allowDuplicate,true);assert.equal(draft.allowDuplicate,true);
});
test('last saved follows creation metadata, not operation date or editing; deletion and empty state fall back',()=>{
 const g=emptyGraph(),a=addPartFact(g,'synthetic-a',100,'2026-12-30'),b=addPartFact(g,'synthetic-b',200,'2020-01-01');a.createdAt='2026-12-30T12:00:00Z';a.updatedAt='2029-01-01T12:00:00Z';b.createdAt='2026-12-30T12:00:01Z';
 assert.equal(lastSavedOperation(g.bankOperations)?.id,b.id);assert.equal(lastSavedOperation([a])?.id,a.id);assert.equal(lastSavedOperation([]),undefined);assert.deepEqual(g.bankOperations,[a,b]);
});
test('equal creation timestamps have deterministic ID order independent of array/restore ordering',()=>{
 const g=emptyGraph(),a=addPartFact(g,'synthetic-a',100),b=addPartFact(g,'synthetic-b',200);a.createdAt=b.createdAt='2026-12-30T12:00:00Z';assert.equal(lastSavedOperation([a,b])?.id,b.id);assert.equal(lastSavedOperation([b,a])?.id,b.id);
});
