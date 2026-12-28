import { useEffect, useRef, useState } from 'react';
import { emptyDraft, fromOperation, type Draft } from './domain';
import { liveQuery } from 'dexie';
import { emptyGraph, type FinanceGraph, type LegacyChange, type RuleAction, type InputSource } from './accounting/model';
import { OperationList } from './accounting/OperationList';
import { ReviewCard, draftFact } from './classification/ReviewCard';
import { selectRule } from './classification/rules';
import { RulesPanel } from './classification/RulesPanel';
import { BackupPanel, MigrationGate } from './backup/BackupPanel';
import { financeDB, inspectDatabase, openFinanceDatabase, readGraph, legacyChanges, type Inspection } from './storage/database';
import { intakeOperation, deleteFinancialOperation, type SaveResult } from './storage/finance-service';
import { IntakePanel } from './IntakePanel';
import { parseNotifications } from './parser';
import { cancelOCR, recognize, warmupOCR } from './ocr';
import { checkOfflineCache, registerPWA } from './pwa';
import { reviewQueue } from './accounting/review';
import { UIIcon } from './UIIcon';
import { version } from '../package.json';

type Tab = 'scan' | 'operations' | 'rules' | 'storage';
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить действие';

export default function App() {
  const [keyboard,setKeyboard]=useState(false);
  const [tab, setTab] = useState<Tab>('scan');
  const [scanView,setScanView]=useState<'home'|'review'>('home');
  const [operationFilter,setOperationFilter]=useState('all');
  const [editRequested,setEditRequested]=useState<string|null>(null);
  const [graph, setGraph] = useState<FinanceGraph>(emptyGraph);
  const operations = graph.bankOperations;
  const [legacyPending, setLegacyPending] = useState<LegacyChange[]>([]);
  const [boot, setBoot] = useState<'checking' | 'migration' | 'ready' | 'error'>('checking');
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [actions, setActions] = useState<Record<string, RuleAction>>({});
  const [unknowns, setUnknowns] = useState<Record<string, boolean>>({});
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Record<string, SaveResult>>({});
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ocrStatus, setOcrStatus] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [scanned, setScanned] = useState(false);
  const [cached, setCached] = useState(false);
  const [ocrReady, setOcrReady] = useState(false);
  const [checking, setChecking] = useState(false);
  const [persistent, setPersistent] = useState<boolean | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [online, setOnline] = useState(navigator.onLine);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const run = useRef(0);
  const applyUpdate = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  const reload = async () => {
    if (!financeDB.isOpen()) return;
    const next = await readGraph(); setGraph(next);
    const changes = await legacyChanges();
    const imported = ((await financeDB.meta.get('importedLegacyPending'))?.value ?? []) as LegacyChange[];
    const merged = new Map(imported.map(c => [c.id,c])); for (const c of changes) merged.set(c.id,c);
    setLegacyPending([...merged.values()]);
  };
  async function finishMigration() {
    try { await openFinanceDatabase(financeDB,true,inspection?.legacy); await reload(); setStorageAvailable(true); setBoot('ready'); }
    catch(e) { setInspection(await inspectDatabase()); throw e; }
  }

  useEffect(() => {
    let active = true;
    financeDB.onCompatibilityChange = message => { setError(message); if (!financeDB.isOpen()) setStorageAvailable(false); };
    void inspectDatabase().then(async state => {
      if (!active) return;
      if (!state.migrated && state.legacy.length) { setInspection(state); setBoot('migration'); return; }
      await openFinanceDatabase(); if (!active) return;
      await reload(); setStorageAvailable(true); setBoot('ready');
    }).catch(e => { if (active) { setStorageAvailable(false); setBoot('error'); setError(messageOf(e)); } });
    navigator.storage?.persisted?.().then(setPersistent).catch(() => setPersistent(null));
    const refresh = () => { void checkOfflineCache().then(setCached); };
    const connection = () => setOnline(navigator.onLine);
    const installable = (event: Event) => { event.preventDefault(); setInstall(event as InstallEvent); };
    applyUpdate.current = registerPWA(refresh, () => setUpdateAvailable(true), () => setError('Не удалось подготовить автономный запуск. Проверьте раздел «Хранение».'));
    refresh();
    navigator.serviceWorker?.addEventListener('controllerchange', refresh);
    window.addEventListener('online', connection); window.addEventListener('offline', connection);
    window.addEventListener('beforeinstallprompt', installable);
    return () => {
      active = false;
      navigator.serviceWorker?.removeEventListener('controllerchange', refresh);
      window.removeEventListener('online', connection); window.removeEventListener('offline', connection);
      window.removeEventListener('beforeinstallprompt', installable);
    };
  }, []);

  useEffect(() => {
    if (boot !== 'ready') return;
    const subscription = liveQuery(async () => ({ graph: await readGraph(), changes: await legacyChanges(), imported: (await financeDB.meta.get('importedLegacyPending'))?.value ?? [] })).subscribe({
      next: value => { setGraph(value.graph); const merged = new Map((value.imported as LegacyChange[]).map(c => [c.id,c])); for (const c of value.changes) merged.set(c.id,c); setLegacyPending([...merged.values()]); },
      error: () => { setStorageAvailable(false); setError('База закрыта или обновлена в другом окне. Обновите приложение.'); },
    });
    return () => subscription.unsubscribe();
  }, [boot]);

  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(()=>{const viewport=window.visualViewport;const update=()=>setKeyboard(!!viewport&&window.innerHeight-viewport.height>150&&document.activeElement?.matches('input,textarea,select')===true);viewport?.addEventListener('resize',update);document.addEventListener('focusin',update);document.addEventListener('focusout',update);return()=>{viewport?.removeEventListener('resize',update);document.removeEventListener('focusin',update);document.removeEventListener('focusout',update);};},[]);
  function feedback() { setNotice(''); setError(''); }
  function patchDraft(id: string, patch: Partial<Draft>) {
    setDrafts(rows => rows.map(d => d.id === id ? { ...d, ...patch } : d));
  }
  async function applyAutomatic(items: Draft[]) {
    setWorking(true);
    try {
      for (const d of items) {
        if (actions[d.id]) continue; // An explicit operation decision has priority over rules.
        let fact; try { fact = draftFact(d); } catch { continue; }
        const result = await intakeOperation(fact,{deliveryId:d.deliveryId ?? `manual:${d.id}`,safeToAuto:d.warnings.length===0});
        setResults(rows => ({...rows,[d.id]:rows[d.id]?.status==='saved'?rows[d.id]:result}));
        if (['saved','replayed'].includes(result.status)) setDrafts(rows=>rows.map(v=>v.id===d.id?{...v,selected:false}:v));
      }
      await reload();
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  function intakeDrafts(items: Draft[], source: InputSource, deliveryId: string = crypto.randomUUID()) {
    return items.map((d,i)=>({...d,inputSource:source as Draft['inputSource'],deliveryId:`${deliveryId}:${i}`}));
  }
  function addManual(){setDrafts(rows=>[...rows,{...emptyDraft(),inputSource:'manual'}]);setScanView('review');setTab('scan');}
  function parseText(text: string, deliveryId?: string) {
    if (drafts.length && !window.confirm('Заменить текущие результаты разбором текста SMS? Сохраненные операции останутся в базе.')) return;
    feedback();
    try {
      const parsed = parseNotifications(text);
      const items = intakeDrafts(parsed.drafts,deliveryId?'share_text':'text',deliveryId);
      setActions({});setUnknowns({});setReviewed({});setResults({});setDrafts(items); setScanned(true);setScanView('review');setTab('scan');
      setNotice(`Без OCR. Найдено операций: ${items.length}. Однозначные полные операции с правилом сохраняются автоматически.${parsed.skippedSecrets ? ' Сообщения с кодами исключены.' : ''}${parsed.skippedNonOperations ? ' Неоперационные сообщения исключены.' : ''}`);
      void applyAutomatic(items);
    } catch { setError('Не удалось разобрать ввод. Вставьте только банковские SMS, не более 32 000 символов.'); }
  }
  async function startOCR(batch?: File[], deliveryId?: string) {
    const sources = batch ?? (file ? [file] : []);
    if (!sources.length) return;
    feedback(); setActions({});setUnknowns({});setReviewed({});setResults({});setBusy(true); setProgress(0); setScanned(false);
    const token = ++run.current;
    const batchId = deliveryId ?? crypto.randomUUID();
    const collected: Draft[] = [];
    let processingIndex = 0;
    try {
      for (let i = 0; i < sources.length; i++) {
      processingIndex = i;
      const text = await recognize(sources[i], (value, status) => {
        if (token !== run.current) return;
        setProgress(Math.round(value * 100));
        setOcrStatus(`${sources.length > 1 ? `${i + 1}/${sources.length} · ` : ''}${status === 'recognizing text' ? 'Читаем уведомления' : status === 'enhancing image contrast' ? 'Усиливаем контраст SMS' : 'Подготавливаем распознавание'}`);
      });
      if (token !== run.current) return;
      const parsed = parseNotifications(text);
      const imageItems = intakeDrafts(parsed.drafts,deliveryId?'share_image':'ocr',`${batchId}:image:${i}`);
      collected.push(...imageItems.map(d => sources.length > 1 ? { ...d, group: `Изображение ${i + 1} · ${d.group}` } : d));
      setDrafts([...collected]); setScanned(true);setScanView('review');setTab('scan');
      if (parsed.drafts.length) {
        setNotice(`Найдено операций: ${parsed.drafts.length}. Проверьте каждую и укажите дату.${parsed.skippedSecrets ? ' Сообщения с кодами исключены.' : ''}`);
      } else {
        setError(text.trim()
          ? 'Текст распознан, но операции не найдены. Проверьте формат SMS или добавьте операцию вручную.'
          : 'Не удалось прочитать текст. Попробуйте скриншот с более крупными и полностью видимыми SMS.');
      }
      setOcrReady(true);
      }
      if (sources.length > 1) setNotice(`Обработано изображений: ${sources.length}. Найдено операций: ${collected.length}. Проверьте каждую и укажите дату.`);
      await applyAutomatic(collected);
    } catch (e) { if (token === run.current) setError(sources.length > 1
      ? `Не удалось обработать изображение ${processingIndex + 1} из ${sources.length}. Последующие изображения не обработаны; уже полученные результаты доступны для проверки. ${messageOf(e)}`
      : messageOf(e)); }
    finally { if (token === run.current) { setBusy(false); setOcrStatus(''); } }
  }
  async function stopOCR() {
    run.current++; setBusy(false); setOcrStatus('');
    await cancelOCR(); setNotice('Распознавание отменено.');
  }
  async function saveOne(d: Draft, defer = false, explicitAction?: RuleAction) {
    if (d.warnings.length && !reviewed[d.id]) throw new Error('Подтвердите проверку неоднозначных банковских полей');
    const fact = draftFact(d);
    fact.quality = 'reviewed';
    const resolution = selectRule(fact,graph.rules,graph.localDirectory);
    const action = defer ? undefined : explicitAction ?? actions[d.id] ?? resolution.rule?.action;
    const result = await intakeOperation(fact,{deliveryId:d.deliveryId??`manual:${d.id}`,safeToAuto:false,manual:true,action,
      allowUnknown:defer||!!unknowns[d.id],allowDuplicate:d.allowDuplicate});
    setResults(rows=>({...rows,[d.id]:result}));
    if (['saved','replayed'].includes(result.status)) setDrafts(rows=>rows.map(v=>v.id===d.id?{...v,selected:false}:v));
    return result;
  }
  async function saveDrafts(items = drafts.filter(d=>d.selected),defer = false, explicitAction?: RuleAction) {
    feedback(); if (!items.length) { setError('Выберите операции для сохранения.'); return; }
    setWorking(true); let saved=0,skipped=0;
    try {
      for (const d of items) { const result=await saveOne(d,defer,explicitAction); if(result.status==='saved')saved++;else if(result.status==='duplicate'||result.status==='replayed')skipped++; }
      await reload(); setNotice(`Сохранено: ${saved}.${skipped?` Повторов пропущено: ${skipped}.`:''}`);
    } catch (e) { await reload(); setError(`${messageOf(e)}${saved?` Уже сохранено: ${saved}.`:''}`); }
    finally { setWorking(false); }
  }
  async function undoDraft(draft:Draft) {
    const result=results[draft.id];if(!result?.operationId)return;
    feedback();setWorking(true);
    try {const fact=await financeDB.bankOperations.get(result.operationId);if(!fact)throw new Error('Операция уже удалена');await deleteFinancialOperation(fact.id,fact.revision,true);setResults(rows=>({...rows,[draft.id]:{status:'cancelled',reasons:[]}}));await reload();setNotice('Автосохранение отменено.');}
    catch(e){setError(messageOf(e));}finally{setWorking(false);}
  }
  async function prepareOffline() {
    feedback(); setChecking(true);
    try {
      const ready = await checkOfflineCache(); setCached(ready);
      if (!ready) throw new Error(import.meta.env.DEV
        ? 'Автономный режим проверяется в сборке: npm run build, затем npm run preview.'
        : 'Компоненты еще не сохранены. Дождитесь загрузки и откройте приложение повторно.');
      await warmupOCR((value, status) => {
        setProgress(Math.round(value * 100));
        setOcrStatus(status === 'recognizing text' ? 'Проверяем OCR' : 'Загружаем локальные компоненты');
      });
      setOcrReady(true); setNotice('Компоненты сохранены, OCR проверен. Теперь проверьте запуск в режиме полета.');
    } catch (e) { setOcrReady(false); setError(messageOf(e)); }
    finally { setChecking(false); setOcrStatus(''); }
  }
  async function requestPersistence() {
    feedback();
    try {
      const granted = await navigator.storage?.persist?.();
      setPersistent(granted ?? null);
      setNotice(granted ? 'Постоянное хранилище предоставлено.' : 'Браузер не предоставил постоянное хранилище. Сохраняйте резервные копии.');
    } catch (e) { setError(messageOf(e)); }
  }
  async function activateUpdate() {
    if (!applyUpdate.current) return;
    if (drafts.length && !window.confirm('Страница перезапустится. Несохраненные правки будут потеряны. Сохраненные операции останутся в базе. Обновить приложение?')) return;
    feedback(); setWorking(true);
    try { await applyUpdate.current(true); }
    catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  const locked = busy || working || checking || boot !== 'ready' || !storageAvailable;
  const queue=reviewQueue(graph,drafts,results);
  const groups = [...new Set(drafts.map(d => d.group))];

  return <div className="app">
    <header className="header compact-header"><div className="header-top">
      <a className="brand" href="#" onClick={e=>{e.preventDefault();setTab('scan');setScanView('home');}} aria-label="Домашние финансы — начало"><img src={`${import.meta.env.BASE_URL}icons/logo.svg`} alt="" width="48" height="48"/><span>Домашние финансы<small>powered by Romanenkov N.</small></span></a>
      <button className="settings-button" aria-label="Настройки" onClick={()=>setTab('storage')}><UIIcon name="settings"/></button></div>
      <div className="header-meta"><span>PWA · {version}</span><span>{online?'Локально':'Без интернета'}</span></div>
    </header>
    <main>
      {updateAvailable && <div className="update-banner" role="status"><div><strong>Доступна новая версия</strong><p>Обновите приложение, чтобы применить исправления. Сохраненные операции останутся в базе.</p></div><button className="primary" disabled={locked} onClick={activateUpdate}>Обновить приложение</button></div>}
      {notice && <div className="message success" role="status">{notice}</div>}
      {error && <div className="message error" role="alert">{error}</div>}

      {boot === 'checking' && <p role="status">Проверяем совместимость локальной базы…</p>}
      {boot === 'migration' && inspection && <MigrationGate inspection={inspection} onMigrate={finishMigration} onProblem={setError}/>}
      {boot === 'error' && <section className="panel"><p>База не изменена. Сохраните имеющиеся копии; очистка данных не требуется.</p><button className="secondary" onClick={()=>location.reload()}>Повторить проверку</button></section>}
      {boot === 'ready' && legacyPending.length>0 && <p className="warning">Есть изменения из старого клиента: {legacyPending.length}. Проверьте раздел «Хранение»; текущий учет не изменен.</p>}
      {boot === 'ready' && <div hidden={tab!=='scan'}>
        <IntakePanel locked={locked} collapsed={scanView==='review'} onManual={addManual} onSelectImage={()=>fileInput.current?.click()} onText={parseText} onImages={async (files, deliveryId) => {
          if (drafts.length && !window.confirm('Заменить несохраненные результаты распознаванием изображений?')) return;
          setDrafts([]); await startOCR(files, deliveryId);
        }}>
        <div className="upload-panel">
          <input ref={fileInput} id="screenshot" className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" disabled={locked}
            onChange={e => {
              const next = e.target.files?.[0]; e.target.value = ''; if (!next) return;
              feedback();
              if (!['image/png', 'image/jpeg', 'image/webp'].includes(next.type)) { setError('Выберите PNG, JPG или WebP.'); return; }
              if (next.size > 20 * 1024 * 1024) { setError('Скриншот должен быть меньше 20 МБ.'); return; }
              if (drafts.length && !window.confirm('Заменить текущий скриншот и несохраненные результаты?')) return;
              setFile(next); setDrafts([]); setScanned(false);
            }} />
          {!preview ? <p className="field-note">Выберите PNG, JPG или WebP, до 20 МБ.</p> : <div className="preview-layout">
            <img className="preview" src={preview} alt="Выбранный скриншот SMS для проверки" />
            <div className="preview-info"><strong>Скриншот выбран</strong><p>Несколько SMS на одном изображении — можно. Обрезанные сообщения потребуют проверки.</p>
              <button className="text-button" onClick={() => fileInput.current?.click()} disabled={locked}>Выбрать другой</button>
              <button className="text-button" disabled={locked} onClick={() => { setFile(null); }}>Убрать изображение</button>
            </div>
          </div>}
          {busy ? <div className="progress-area"><div className="progress-label"><span>{ocrStatus}</span><span>{progress}%</span></div><progress value={progress} max={100} /><button className="text-button" onClick={stopOCR}>Отменить</button></div>
            : <button className="primary full" disabled={!file || locked} onClick={() => {
              if (drafts.length && !window.confirm('Повторное распознавание заменит текущие несохраненные правки. Продолжить?')) return;
              void startOCR();
            }}>Распознать на устройстве <span aria-hidden="true">→</span></button>}
          <p className="privacy-note"><span aria-hidden="true">◈</span> Изображение не отправляется в интернет и не сохраняется в базе.</p>
        </div></IntakePanel>
        <section className="panel review-overview" hidden={scanView!=='home'}><h2>Требуют проверки {queue.total>0&&<span className="count">{queue.total}</span>}</h2>
         {!queue.total?<p className="field-note">Нет операций на проверке</p>:<div className="review-links">
          {queue.intake.length>0&&<button className="text-button" onClick={()=>setScanView('review')}>Результаты приема <strong>{queue.intake.length}</strong><span aria-hidden="true">›</span></button>}
          {queue.classification.length>0&&<button className="text-button" onClick={()=>{setOperationFilter('pending');setEditRequested(null);setTab('operations');}}>Ожидают классификации <strong>{queue.classification.length}</strong><span aria-hidden="true">›</span></button>}
          {queue.analytics.length>0&&<button className="text-button" onClick={()=>{setOperationFilter('analytics');setEditRequested(null);setTab('operations');}}>Неполная аналитика <strong>{queue.analytics.length}</strong><span aria-hidden="true">›</span></button>}
         </div>}
         {drafts.length>0&&<button className="text-button" onClick={()=>setScanView('review')}>Последний результат приема</button>}
        </section>
        <section className="results" hidden={scanView!=='review'}>
          <button className="text-button" onClick={()=>setScanView('home')}>← Добавить операции</button>
          {busy&&<div role="status">{ocrStatus} · {progress}% <button className="text-button" onClick={stopOCR}>Отменить</button></div>}
          <div className="section-heading"><h2>Проверка операций {drafts.length > 0 && <span className="count">{drafts.length}</span>}</h2></div>
          {drafts.length === 0 && <div className="empty"><span aria-hidden="true">≋</span><h3>{scanned ? 'Не удалось выделить операции' : 'Здесь появятся операции'}</h3><p>После распознавания проверьте сумму, получателя, карту и дату. Полные однозначные операции с подтвержденным правилом сохраняются автоматически; остальные требуют проверки.</p></div>}
          <fieldset disabled={locked} className="plain-fieldset">
            {groups.map(group => <section key={group} className="draft-group">
              <div className="group-heading"><strong>{group}</strong><label>Дата для этой группы<input type="date" aria-label={`Дата группы: ${group}`} onChange={e => {
                const date = e.target.value; setDrafts(rows => rows.map(d => d.group === group && !['saved','replayed'].includes(results[d.id]?.status) ? { ...d, date } : d));
              }} /></label></div>
              {drafts.filter(d=>d.group===group).map((draft,index)=><ReviewCard key={draft.id} draft={draft} index={index} graph={graph}
                action={actions[draft.id]} onAction={action=>setActions(rows=>({...rows,[draft.id]:action}))}
                allowUnknown={!!unknowns[draft.id]} onAllowUnknown={value=>setUnknowns(rows=>({...rows,[draft.id]:value}))}
                reviewed={!!reviewed[draft.id]} onReviewed={value=>setReviewed(rows=>({...rows,[draft.id]:value}))}
                onPatch={patch=>patchDraft(draft.id,patch)} onSave={()=>void saveDrafts([draft])} onDefer={()=>void saveDrafts([draft],true)}
                onRulesSaved={action=>{void reload();void saveDrafts([draft],false,action);}} result={results[draft.id]} onUndo={()=>void undoDraft(draft)} onEdit={id=>{setEditRequested(id);setTab('operations');}}/>)}
            </section>)}
          </fieldset>
          <button className="text-button add-manual" disabled={locked} onClick={addManual}>+ Добавить вручную</button>
          {drafts.length > 0 && <button className="secondary" disabled={locked} onClick={()=>void applyAutomatic(drafts)}>Проверить и применить правила</button>}
          {drafts.length > 0 && <div className="save-bar"><span>Выбрано: {drafts.filter(d => d.selected).length}</span><button className="primary" disabled={locked || !storageAvailable} onClick={()=>void saveDrafts()}>{working ? 'Сохраняем…' : 'Сохранить выбранные'}</button></div>}
        </section>
      </div>}

      {boot === 'ready' && tab === 'operations' && <OperationList key={`${editRequested??'list'}:${operationFilter}`} initialFilter={operationFilter} initialEditId={editRequested} graph={graph} onChanged={reload} onAdd={()=>{setTab('scan');setScanView('home');}}/>}
      {boot === 'ready' && tab === 'rules' && <RulesPanel graph={graph} onChanged={reload}/>}

      {boot === 'ready' && tab === 'storage' && <div className="storage-grid">
        <section className="panel"><h2>Настройки и хранение</h2><h3>Готовность к работе</h3>
          <div className="status-row"><span>Файлы приложения и OCR</span><strong>{cached ? 'Сохранены' : 'Нужна проверка'}</strong></div>
          <div className="status-row"><span>Проверка запуска OCR</span><strong>{ocrReady ? 'Выполнена' : 'Не выполнена'}</strong></div>
          <p className="muted">После проверки закройте приложение, включите режим полета и снова откройте его с главного экрана.</p>
          <button className="primary full" disabled={locked} onClick={prepareOffline}>{checking ? `${ocrStatus} · ${progress}%` : 'Проверить автономную готовность'}</button>
          {install ? <button className="secondary full" disabled={locked} onClick={async () => { try { await install.prompt(); await install.userChoice; setInstall(null); } catch (e) { setError(messageOf(e)); } }}>Установить на главный экран</button>
            : <p className="field-note">Установка: меню Chrome → «Добавить на главный экран» → «Установить».</p>}
        </section>
        <section className="panel"><span className="eyebrow">ЛОКАЛЬНАЯ БАЗА</span><h2>Хранение данных</h2>
          <div className="status-row"><span>Сохранено операций</span><strong>{operations.length}</strong></div>
          <div className="status-row"><span>Постоянное хранилище</span><strong>{persistent === true ? 'Предоставлено' : persistent === false ? 'Не предоставлено' : 'Не проверено'}</strong></div>
          <p className="muted">Запрос уменьшает риск автоматической очистки. Удаление данных браузера все равно удалит базу.</p>
          <button className="secondary full" onClick={requestPersistence} disabled={locked || persistent === true}>Запросить постоянное хранилище</button>
        </section>
        <BackupPanel graph={graph} legacyPending={legacyPending} onChanged={reload} onReviewLegacy={op=>{const d=fromOperation(op);d.id=crypto.randomUUID();d.group='Сверка старого клиента';d.inputSource='manual';setDrafts(rows=>[...rows,d]);setScanView('review');setTab('scan');}}/>
      </div>}
    </main>
    <nav className="bottom-nav" hidden={keyboard} aria-label="Разделы">{([['scan','Ввод'],['operations','Операции'],['rules','Правила'],['storage','Еще']] as const).map(([id,title])=><button key={id} disabled={boot!=='ready'} aria-current={tab===id?'page':undefined} onClick={()=>{setEditRequested(null);setOperationFilter('all');if(id==='scan')setScanView('home');setTab(id);feedback();}}><UIIcon name={id}/><span>{title}</span></button>)}</nav>
  </div>;
}
