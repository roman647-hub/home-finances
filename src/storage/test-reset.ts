import { financeDB, assertCompatibility, canonicalTables, readBackupState, type FinanceDB } from './database.ts';
import { encodeFinanceBackup } from '../backup/format.ts';
import { stableJSON } from '../classification/rules.ts';

export const RESET_CONFIRMATION = 'УДАЛИТЬ ТЕСТЫ';
export async function prepareTestReset(appVersion:string,db:FinanceDB=financeDB){
  const state=await readBackupState(db);
  return {fingerprint:stableJSON(state),backup:encodeFinanceBackup(state.graph,state.legacyPending,appVersion)};
}
// Only an explicitly confirmed snapshot may be cleared. The directory is retained.
export async function clearTestData(fingerprint:string,confirmation:string,db:FinanceDB=financeDB){
  if(confirmation!==RESET_CONFIRMATION)throw new Error('Введите фразу подтверждения очистки');
  return db.transaction('rw',[...canonicalTables(db),db.operations],async()=>{
    await assertCompatibility(db);
    const state=await readBackupState(db);
    if(stableJSON(state)!==fingerprint)throw new Error('Данные изменились после выгрузки копии. Скачайте свежую копию перед очисткой.');
    for(const table of [db.bankOperations,db.accountingEvents,db.allocations,db.accountingLinks,db.rules,db.operations])await table.clear();
    const tombstones=await db.tombstones.toArray();
    await db.tombstones.bulkDelete(tombstones.filter(t=>t.entityType!=='directory').map(t=>t.id));
    const meta=await db.meta.toArray();
    await db.meta.bulkDelete(meta.filter(m=>m.key.startsWith('receipt:')).map(m=>m.key));
    await db.meta.bulkPut([{key:'legacyBaseline',value:[]},{key:'importedLegacyPending',value:[]}]);
    return {operations:state.graph.bankOperations.length,rules:state.graph.rules.length,directoryKept:state.graph.localDirectory.length};
  });
}
