import { emptyGraph, type DirectoryEntry } from '../accounting/model.ts';
import { stableJSON } from '../classification/rules.ts';
import { decodeFinanceBackup } from './format.ts';
import { assertCompatibility, financeDB, type FinanceDB } from '../storage/database.ts';

export function decodeDirectoryImport(text:string,existing:DirectoryEntry[]):DirectoryEntry[]{
 if(new TextEncoder().encode(text).length>8*1024*1024)throw new Error('Справочник больше 8 МБ');
 let data;try{data=JSON.parse(text);}catch{throw new Error('Некорректный JSON справочника');}
 if(!data||data.format!=='home-finances-directory'||data.version!==1||!Array.isArray(data.entries)||data.entries.length>10000||Object.keys(data).some(k=>!['format','version','entries'].includes(k)))throw new Error('Нужен JSON home-finances-directory версии 1');
 const incomingIds=new Set(data.entries.map((e:DirectoryEntry)=>e.id));
 if(incomingIds.size!==data.entries.length)throw new Error('Повтор ID в справочнике');
 // Reuse the complete entity/reference validator; no arbitrary JSON enters IndexedDB.
 const graph={...emptyGraph(),localDirectory:[...existing.filter(e=>!incomingIds.has(e.id)),...data.entries]};
 const validated=decodeFinanceBackup(JSON.stringify({...graph,format:'home-finances',version:2,schemaRevision:2,catalogRevision:2,appVersion:'directory-import',exportedAt:new Date().toISOString(),legacyPending:[]}));
 return validated.snapshot.localDirectory.filter(e=>incomingIds.has(e.id));
}
export function directoryImportPreview(incoming:DirectoryEntry[],existing:DirectoryEntry[]){
 let added=0,same=0,conflicts=0;
 for(const e of incoming){const old=existing.find(a=>a.id===e.id);if(!old)added++;else if(stableJSON(old)===stableJSON(e))same++;else conflicts++;}
 return{added,same,conflicts};
}
export async function importDirectory(incoming:DirectoryEntry[],db:FinanceDB=financeDB){
 return db.transaction('rw',db.localDirectory,db.tombstones,db.meta,async()=>{
  await assertCompatibility(db);
  const existing=await db.localDirectory.toArray();
  const tombs=await db.tombstones.where('entityType').equals('directory').toArray();
  const add=incoming.filter(e=>!existing.some(a=>a.id===e.id)&&!tombs.some(t=>t.entityId===e.id));
  if(add.some(e=>e.kind==='account'&&[...existing,...add].some(old=>old.id!==e.id&&old.kind==='account'&&old.accountKind===e.accountKind&&old.accountMask===e.accountMask)))throw new Error('Вид и маска уже есть под другим ID. Сверьте справочник; повторный счет не добавлен.');
  // Validate the actual merged result; a conflicting parent must not change its meaning silently.
  decodeDirectoryImport(JSON.stringify({format:'home-finances-directory',version:1,entries:add}),existing);
  if(incoming.some(e=>existing.some(a=>a.id===e.id&&stableJSON(a)!==stableJSON(e)))&&add.some(e=>e.linkedAccountId))throw new Error('Конфликт зависимостей справочника. Импорт отменен, текущие данные сохранены.');
  await db.localDirectory.bulkAdd(add);return{added:add.length,skipped:incoming.length-add.length};
 });
}
