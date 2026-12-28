import { useEffect, useMemo, useState } from 'react';
import { encodeBackup, decodeBackup } from '../backup';
import type { Operation } from '../domain';
import type { FinanceGraph, LegacyChange } from '../accounting/model';
import { acknowledgeLegacyChange, readBackupState, type Inspection } from '../storage/database';
import { encodeFinanceBackup, decodeFinanceBackup, MAX_V2_BACKUP_SIZE, type DecodedBackup } from './format';
import { planFinanceRestore, restoreFinanceBackup } from './restore';
import { version } from '../../package.json';

export function downloadJSON(text:string,name:string){const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
export function MigrationGate({inspection,onMigrate,onProblem}:{inspection:Inspection;onMigrate:()=>Promise<void>;onProblem:(message:string)=>void}){
 const [downloaded,setDownloaded]=useState(false),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
 useEffect(()=>{setDownloaded(false);setConfirmed(false);},[inspection]);
 return <section className="panel migration-gate"><h2>Подготовка сохраненных данных</h2><p>Найдено операций прежней версии: {inspection.legacy.length}. Сначала сохраните JSON-копию v1. Затем приложение перенесет факты с прежними ID и оставит классификацию неизвестной.</p><p>Закройте другие окна «Домашних финансов». Если вы открыли приложение через «Поделиться», после переноса повторите передачу.</p>
  <button className="primary" disabled={busy} onClick={()=>{try{const text=encodeBackup(inspection.legacy);decodeBackup(text);downloadJSON(text,`home-finances-before-migration-${new Date().toISOString().slice(0,10)}.json`);setDownloaded(true);}catch(e){onProblem((e as Error).message);}}}>Скачать копию v1 до переноса</button>
  <label className="checkbox"><input type="checkbox" disabled={!downloaded||busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Копия сохранена, можно переносить данные</label>
  <button className="secondary" disabled={!downloaded||!confirmed||busy} onClick={async()=>{setBusy(true);try{await onMigrate();}catch(e){onProblem((e as Error).message);}finally{setBusy(false);}}}>{busy?'Переносим и проверяем…':'Перенести данные'}</button>
 </section>;
}
export function BackupPanel({graph,legacyPending,onChanged,onReviewLegacy}:{graph:FinanceGraph;legacyPending:LegacyChange[];onChanged:()=>Promise<void>;onReviewLegacy:(op:Operation)=>void}){
 const [incoming,setIncoming]=useState<DecodedBackup|null>(null),[restoreDeleted,setRestoreDeleted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const preview=useMemo(()=>{if(!incoming)return null;try{return {plan:planFinanceRestore(incoming,graph,restoreDeleted),error:''};}catch(e){return{plan:null,error:(e as Error).message};}},[incoming,graph,restoreDeleted]);
 const run=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError('');setNotice('');try{await fn();await onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section className="panel backup-panel"><span className="eyebrow">РЕЗЕРВНАЯ КОПИЯ</span><h2>Сохранить и восстановить</h2>
  <p className="muted">JSON v2 без пароля содержит операции, классификацию, персональный справочник, правила и маркеры удаления. Сохраняйте его в личном месте. Текста SMS и скриншотов в копии нет. Можно восстановить копии v1 и v2.</p>
  {error&&<p role="alert" className="warning">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <div className="backup-actions"><button className="primary" disabled={busy} onClick={()=>void run(async()=>{const snapshot=await readBackupState();downloadJSON(encodeFinanceBackup(snapshot.graph,snapshot.legacyPending,version),`home-finances-${new Date().toISOString().slice(0,10)}.json`);setNotice('Файл резервной копии подготовлен для скачивания.');})}>Скачать копию</button>
  <label className={`secondary file-button ${busy?'disabled':''}`}>Выбрать копию<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(async()=>{if(file.size>MAX_V2_BACKUP_SIZE)throw new Error('Файл больше 32 МБ');setIncoming(decodeFinanceBackup(await file.text()));setRestoreDeleted(false);});}}/></label></div>
  {incoming&&<div className="restore-preview"><h3>Копия v{incoming.sourceVersion}: операций {incoming.snapshot.bankOperations.length}</h3>{preview?.error&&<p role="alert" className="warning">{preview.error}</p>}
   {preview?.plan&&<><p>Новых: {preview.plan.saved}. Совпадений: {preview.plan.skipped}. Конфликтов: {preview.plan.conflicts}. Ранее удаленных: {preview.plan.deleted}.</p><p>При конфликтах остаются текущие данные; правила повторно не применяются.</p>{preview.plan.notices.map((n,i)=><p key={i} className="warning">{n}</p>)}</>}
   <label className="checkbox"><input type="checkbox" checked={restoreDeleted} onChange={e=>setRestoreDeleted(e.target.checked)}/>Явно восстановить ранее удаленные записи из этой копии</label>
   <div className="actions"><button className="primary" disabled={busy||!preview?.plan} onClick={()=>void run(async()=>{const result=await restoreFinanceBackup(incoming,restoreDeleted);setIncoming(null);setNotice(`Восстановлено: ${result.saved}. Повторов пропущено: ${result.skipped}. Конфликтов: ${result.conflicts}. Ранее удаленных пропущено: ${result.deleted}.`);})}>Подтвердить восстановление</button><button className="secondary" onClick={()=>setIncoming(null)}>Отмена</button></div>
  </div>}
  {legacyPending.length>0&&<div className="legacy-reconciliation"><h3>Изменения из старого окна: {legacyPending.length}</h3><p>Они сохранены отдельно и не меняют текущий учет. Сначала сравните с канонической операцией.</p>{legacyPending.map(change=><article key={change.id} className="panel"><h4>{change.kind==='added'?'Новая старая запись':change.kind==='deleted'?'Удаление в старом окне':'Правка в старом окне'}</h4><p>Было: {change.before?`${change.before.date} · ${change.before.party} · ${(change.before.amountMinor/100).toFixed(2)} ₽`:'—'}</p><p>Стало: {change.after?`${change.after.date} · ${change.after.party} · ${(change.after.amountMinor/100).toFixed(2)} ₽`:'—'}</p><div className="actions">{change.after&&<button className="secondary" onClick={()=>onReviewLegacy(change.after!)}>Добавить как отдельный факт на проверку</button>}<button className="text-button" onClick={()=>void run(async()=>{await acknowledgeLegacyChange(change);})}>Сверено: оставить текущий учет</button></div></article>)}</div>}
 </section>;
}
