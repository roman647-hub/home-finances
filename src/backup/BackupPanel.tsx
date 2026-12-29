import { useEffect, useMemo, useRef, useState } from 'react';
import { encodeBackup, decodeBackup } from '../backup';
import type { FinanceGraph, LegacyChange } from '../accounting/model';
import { type Inspection } from '../storage/database';
import { MAX_V2_BACKUP_SIZE } from './format';
import { commitDataChange, exportData, prepareDataChange, snapshotSize, scopeLabels, type DataPlan } from './management';
import { UIIcon } from '../UIIcon';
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
export function BackupPanel({graph,legacyPending,onChanged}:{graph:FinanceGraph;legacyPending:LegacyChange[];onChanged:()=>Promise<void>}){
 const [plan,setPlan]=useState<DataPlan|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const size=useMemo(()=>{try{return snapshotSize(graph,legacyPending,version);}catch{return null;}},[graph,legacyPending]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');setNotice('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 const rows=[['database','database','Вся база',size===null?'Размер недоступен':`Объем данных ≈ ${size<1024?`${size} Б`:`${Math.ceil(size/1024)} КБ`}`],['directory','directory','Справочники',`${graph.localDirectory.length} ${plural(graph.localDirectory.length,['запись','записи','записей'])}`],['rules','rules','Правила',`${graph.rules.length} ${plural(graph.rules.length,['правило','правила','правил'])}`],['operations','operations','Операции',`${graph.bankOperations.length} ${plural(graph.bankOperations.length,['операция','операции','операций'])}`]] as const;
 return <section className="data-management" aria-labelledby="data-heading"><h2 id="data-heading">Управление данными</h2>
  {error&&<p role="alert" className="warning">{error}</p>}{notice&&<p role="status" className="data-notice">{notice}</p>}
  {rows.map(([scope,icon,title,subtitle])=><article className={`data-card data-${scope}`} key={scope} aria-label={title}>
   <div className="data-card-heading"><UIIcon name={icon}/><div><h3>{title}</h3><p>{subtitle}</p></div>{scope==='operations'&&<button className="text-button data-clear" disabled={busy} onClick={()=>void run(async()=>setPlan(await prepareDataChange(scope)))}>Очистить</button>}</div>
   {scope!=='operations'&&<div className="data-actions">
    <button disabled={busy} aria-label={`Сохранить: ${title}`} onClick={()=>void run(async()=>{downloadJSON(await exportData(scope,version),scope==='database'?'backup.json':scope==='directory'?'directory.json':'rules.json');setNotice(`${title}: файл подготовлен.`);})}><UIIcon name="download"/><span>Сохранить</span></button>
    <label className={`file-button ${busy?'disabled':''}`}><UIIcon name="upload"/><span>Загрузить</span><input type="file" aria-label={`Загрузить: ${title}`} accept=".json,application/json" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void run(async()=>{if(file.size>MAX_V2_BACKUP_SIZE)throw new Error('Файл больше 32 МБ');setPlan(await prepareDataChange(scope,await file.text()));});}}/></label>
    <button className="data-clear" disabled={busy} aria-label={`Очистить: ${title}`} onClick={()=>void run(async()=>setPlan(await prepareDataChange(scope)))}><UIIcon name="trash"/><span>Очистить</span></button>
   </div>}
  </article>)}
  {plan&&<DataConfirmation plan={plan} busy={busy} onCancel={()=>setPlan(null)} onConfirm={()=>void run(async()=>{const pending=plan;setPlan(null);await commitDataChange(pending);await onChanged();setNotice(`${scopeLabels[pending.scope]}: ${pending.kind==='clear'?'очищено':'загрузка завершена'}.`);})}/>}
 </section>;
}
function plural(n:number,forms:[string,string,string]){return forms[n%100>=11&&n%100<=14?2:n%10===1?0:n%10>=2&&n%10<=4?1:2];}
function DataConfirmation({plan,busy,onCancel,onConfirm}:{plan:DataPlan;busy:boolean;onCancel:()=>void;onConfirm:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{ref.current?.showModal();},[]);
 const counts=(v:DataPlan['before'])=>plan.scope==='database'?`операций: ${v.operations}, записей справочников: ${v.directory}, правил: ${v.rules}`:String(plan.scope==='operations'?v.operations:plan.scope==='directory'?v.directory:v.rules);
 return <dialog ref={ref} className="data-dialog" aria-labelledby="data-dialog-title" onCancel={e=>{e.preventDefault();onCancel();}}><h2 id="data-dialog-title">{plan.kind==='clear'?'Очистить':'Заменить'}: {scopeLabels[plan.scope]}</h2>
  <p>Сейчас: {counts(plan.before)}.{plan.kind==='replace'&&<> В файле: {counts(plan.after)}.</>}</p>
  <p>{plan.kind==='replace'?'Текущие записи выбранного раздела будут полностью заменены содержимым файла.':'Все записи выбранного раздела будут удалены.'} {plan.scope==='database'?'Операции, справочники и правила изменятся вместе.':plan.scope==='operations'?'Правила и справочники сохранятся.':plan.scope==='rules'?'Операции, их классификация и справочники сохранятся.':'Операции и правила сохранятся.'} Отменить выполненное действие можно загрузкой сохраненной копии.</p>
  <div className="actions"><button className="secondary" autoFocus disabled={busy} onClick={onCancel}>Отмена</button><button className={plan.kind==='clear'?'danger-button':'primary'} disabled={busy} onClick={onConfirm}>{plan.kind==='clear'?'Очистить':'Заменить'}</button></div>
 </dialog>;
}
