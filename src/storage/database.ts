import Dexie, { type Table, type Transaction } from 'dexie';
import { decodeBackup, encodeBackup } from '../backup.ts';
import type { Operation } from '../domain.ts';
import { bankFromLegacy, createPending, emptyGraph, validateBundle, type Allocation, type AccountingEvent,
  type BankOperation, type AccountingLink, type ClassificationRule, type DirectoryEntry, type Tombstone,
  type FinanceGraph, type LegacyChange } from '../accounting/model.ts';

export const DATABASE_NAME = 'home-finances-v1';
export interface MetaRow { key: string; value: unknown }
export interface Inspection { schemaVersion: number; legacy: Operation[]; migrated: boolean }
export class FinanceDB extends Dexie {
  operations!: Table<Operation,string>;
  bankOperations!: Table<BankOperation,string>;
  accountingEvents!: Table<AccountingEvent,string>;
  allocations!: Table<Allocation,string>;
  accountingLinks!: Table<AccountingLink,string>;
  localDirectory!: Table<DirectoryEntry,string>;
  rules!: Table<ClassificationRule,string>;
  meta!: Table<MetaRow,string>;
  tombstones!: Table<Tombstone,string>;
  private failMigration: boolean;
  expectedLegacySnapshot?: string;
  onCompatibilityChange: (message: string) => void = () => {};
  constructor(name = DATABASE_NAME, failMigration = false) {
    super(name,{ autoOpen:false });
    this.failMigration = failMigration;
    this.version(1).stores({ operations:'id, date, createdAt' });
    this.version(2).stores({ operations:'id, date, createdAt', bankOperations:'id, date, createdAt',
      accountingEvents:'id, &bankOperationId', allocations:'id, eventId', accountingLinks:'id, fromOperationId, toOperationId',
      localDirectory:'id, kind', rules:'id', meta:'key', tombstones:'id, entityType, entityId' })
      .upgrade(async tx => this.seed(tx,await tx.table('operations').toArray()));
    this.on('populate',async tx => { await this.seed(tx,[]); await tx.table('meta').put({key:'compatibility',value:{dataRevision:2,minClient:3,catalogRevision:2}}); });
    // Contract barrier only: historical rows, IDs, revisions and amounts remain unchanged.
    this.version(3).stores({}).upgrade(async tx => {
      const old=(await tx.table('meta').get('compatibility'))?.value;
      if(!old||old.dataRevision!==1||old.minClient>2||old.catalogRevision!==1)throw new Error('Неизвестный контракт данных; обновление отменено');
      await tx.table('meta').put({key:'compatibility',value:{dataRevision:2,minClient:3,catalogRevision:2}});
    });
    this.on('versionchange',() => { this.close(); this.onCompatibilityChange('Данные обновлены в другом окне. Обновите приложение; запись остановлена.'); return false; });
    this.on('blocked',() => this.onCompatibilityChange('Закройте другие окна приложения: они удерживают прежнюю базу. Данные не очищайте.'));
  }
  private async seed(tx: Transaction, legacy: Operation[]) {
    // Validate the pre-existing snapshot without rewriting or normalizing its fields.
    legacy = decodeBackup(encodeBackup(legacy));
    if (this.expectedLegacySnapshot !== undefined && legacySignature(legacy) !== this.expectedLegacySnapshot) throw new Error('Старые записи изменились после выгрузки копии. Перенос отменен; скачайте свежую копию.');
    const facts = legacy.map(bankFromLegacy), events: AccountingEvent[] = [], allocations: Allocation[] = [];
    for (const fact of facts) {
      const bundle = createPending(fact);
      if (validateBundle(fact,bundle.event,bundle.allocations).length) throw new Error('Старые данные требуют проверки; миграция отменена');
      events.push(bundle.event); allocations.push(...bundle.allocations);
    }
    await tx.table('bankOperations').bulkAdd(facts);
    await tx.table('accountingEvents').bulkAdd(events);
    await tx.table('allocations').bulkAdd(allocations);
    if (this.failMigration) throw new Error('Synthetic migration failure');
    const copied = await tx.table('bankOperations').toArray() as BankOperation[];
    const copiedById = new Map(copied.map(f=>[f.id,f]));
    if (copied.length !== legacy.length || facts.some(f => JSON.stringify(f) !== JSON.stringify(copiedById.get(f.id)))) throw new Error('Не прошла сверка переноса');
    await tx.table('meta').bulkPut([
      { key:'compatibility',value:{ dataRevision:1,minClient:2,catalogRevision:1 } },
      { key:'legacyBaseline',value:legacy },
      { key:'migration',value:{ completed:true,legacyCount:legacy.length,completedAt:new Date().toISOString(),
        totals:facts.reduce<Record<string,number>>((sum,f) => { const key=`${f.bankType}:${f.currency}`; sum[key]=(sum[key]??0)+f.amountMinor; return sum; },{}) } },
    ]);
  }
}
export const financeDB = new FinanceDB();
export function canonicalTables(db: FinanceDB) { return [db.bankOperations,db.accountingEvents,db.allocations,db.accountingLinks,db.localDirectory,db.rules,db.meta,db.tombstones]; }

// No Dexie.open/reload is allowed before this read-only preflight.
export function inspectDatabase(name = DATABASE_NAME): Promise<Inspection> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(name);
    let nonexistent = false;
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) { nonexistent = true; request.transaction!.abort(); }
    };
    request.onerror = () => nonexistent ? resolve({ schemaVersion:0,legacy:[],migrated:false }) : reject(request.error);
    request.onblocked = () => reject(new Error('Закройте другие окна приложения для чтения базы'));
    request.onsuccess = () => {
      const connection = request.result;
      const schemaVersion = connection.version / 10;
      if (schemaVersion > 3) { connection.close(); reject(new Error('Нужна более новая версия приложения. База не изменена.')); return; }
      const migrated = connection.objectStoreNames.contains('bankOperations');
      if (!connection.objectStoreNames.contains('operations')) { connection.close(); resolve({ schemaVersion,legacy:[],migrated }); return; }
      const tx = connection.transaction('operations','readonly');
      const read = tx.objectStore('operations').getAll();
      tx.oncomplete = () => { connection.close(); try { const legacy = decodeBackup(encodeBackup(read.result as Operation[])); resolve({ schemaVersion,legacy,migrated }); } catch(e) { reject(e); } };
      tx.onerror = () => { connection.close(); reject(tx.error); };
    };
  });
}
export const legacySignature = (operations: Operation[]) => JSON.stringify(decodeBackup(encodeBackup(operations)).sort((a,b)=>a.id.localeCompare(b.id)));
export async function assertCompatibility(db:FinanceDB) {
  const c=(await db.meta.get('compatibility'))?.value as {dataRevision:number;minClient:number;catalogRevision:number}|undefined;
  if(!c||c.dataRevision!==2||c.minClient>5||c.catalogRevision!==2)throw new Error('Нужна более новая версия приложения; запись остановлена.');
}
export async function openFinanceDatabase(db = financeDB, consentToMigrate = false, expectedLegacy?: Operation[]) {
  if (db.isOpen()) return;
  const inspection = await inspectDatabase(db.name);
  if (!inspection.migrated && inspection.legacy.length && !consentToMigrate) throw new Error('Сначала скачайте и подтвердите сохранение копии v1 перед переносом данных');
  if (!inspection.migrated && consentToMigrate) {
    db.expectedLegacySnapshot = legacySignature(expectedLegacy ?? inspection.legacy);
    if (db.expectedLegacySnapshot !== legacySignature(inspection.legacy)) throw new Error('Старые записи изменились после выгрузки копии. Скачайте свежую копию.');
  }
  await db.open();
  try { await assertCompatibility(db); } catch { db.close(); throw new Error('Формат данных требует обновления приложения'); }
}
export async function readGraph(db = financeDB): Promise<FinanceGraph> {
  if (!db.isOpen()) throw new Error('База не открыта: сначала проверка совместимости');
  return db.transaction('r',canonicalTables(db),async () => ({
    bankOperations:await db.bankOperations.toArray(),accountingEvents:await db.accountingEvents.toArray(),
    allocations:await db.allocations.toArray(),accountingLinks:await db.accountingLinks.toArray(),
    localDirectory:await db.localDirectory.toArray(),rules:await db.rules.toArray(),tombstones:await db.tombstones.toArray(),
  }));
}
export async function legacyChanges(db = financeDB): Promise<LegacyChange[]> {
  return db.transaction('r',db.meta,db.operations,async () => {
    const baseline = ((await db.meta.get('legacyBaseline'))?.value ?? []) as Operation[];
    const current = decodeBackup(encodeBackup(await db.operations.toArray()));
    const old = new Map(baseline.map(op => [op.id,op])); const next = new Map(current.map(op => [op.id,op]));
    const changes: LegacyChange[] = [];
    for (const [id,before] of old) {
      const after = next.get(id) ?? null;
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({id,kind:after?'changed':'deleted',before,after});
    }
    for (const [id,after] of next) if (!old.has(id)) changes.push({id,kind:'added',before:null,after});
    return changes;
  });
}
export async function acknowledgeLegacyChange(change: LegacyChange, db = financeDB) {
  return db.transaction('rw',db.meta,db.operations,async () => {
    await assertCompatibility(db);
    const imported = ((await db.meta.get('importedLegacyPending'))?.value ?? []) as LegacyChange[];
    const pending = imported.find(c=>c.id===change.id);
    const current = await db.operations.get(change.id) ?? null;
    const baseline = ((await db.meta.get('legacyBaseline'))?.value ?? []) as Operation[];
    const before = baseline.find(op=>op.id===change.id) ?? null;
    const liveChange = JSON.stringify(before)!==JSON.stringify(current);
    if (liveChange) {
      if (JSON.stringify(current)!==JSON.stringify(change.after)||JSON.stringify(before)!==JSON.stringify(change.before)) throw new Error('Старая запись уже изменилась снова. Обновите сверку.');
      await db.meta.put({key:'legacyBaseline',value:[...baseline.filter(op=>op.id!==change.id),...(current?[current]:[])]});
    } else if (!pending || JSON.stringify(pending)!==JSON.stringify(change)) throw new Error('Сверка уже изменилась. Обновите список.');
    if(pending) await db.meta.put({key:'importedLegacyPending',value:imported.filter(c=>c.id!==change.id)});
  });
}
export async function readBackupState(db=financeDB) {
  return db.transaction('r',[...canonicalTables(db),db.operations],async()=>{
    const graph=await readGraph(db), changes=await legacyChanges(db);
    const imported=((await db.meta.get('importedLegacyPending'))?.value??[]) as LegacyChange[];
    const merged=new Map(imported.map(c=>[c.id,c]));for(const c of changes)merged.set(c.id,c);
    return {graph,legacyPending:[...merged.values()]};
  });
}
export function graphFromLegacy(legacy: Operation[]): FinanceGraph {
  const graph = emptyGraph();
  for (const op of legacy) { const fact=bankFromLegacy(op); const bundle=createPending(fact); graph.bankOperations.push(fact); graph.accountingEvents.push(bundle.event); graph.allocations.push(...bundle.allocations); }
  return graph;
}

// Once explicit ownership links are used, pre-link clients must stop all writes.
export async function protectLinkAccounting(db:FinanceDB=financeDB){
 const c=(await db.meta.get('compatibility'))!.value as {dataRevision:number;minClient:number;catalogRevision:number};
 const minClient=(await db.accountingEvents.toArray()).some(e=>e.funding)?5:4;
 if(c.minClient<minClient)await db.meta.put({key:'compatibility',value:{...c,minClient}});
}
