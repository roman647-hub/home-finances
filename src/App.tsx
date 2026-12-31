import { LastOperationCard } from './LastOperationCard';
import { QuickDate } from './QuickDate';
import { bankFieldsChanged, patchIntakeDraft, fillMissingGroupDate } from './intake-ui';
import { SaveToast } from './SaveToast';
import { savedEntry, undoSaved, type SaveFeedback } from './save-feedback';
import { ReportsPanel } from './reports/ReportsPanel';
import { useEffect, useRef, useState } from 'react';
import { emptyDraft, validDate, type Draft } from './domain';
import { liveQuery } from 'dexie';
import { emptyGraph, type FinanceGraph, type LegacyChange, type RuleAction, type InputSource, type ClassificationRule } from './accounting/model';
import { OperationList } from './accounting/OperationList';
import { ReviewCard, draftFact } from './classification/ReviewCard';
import { selectRule, stableJSON } from './classification/rules';
import { RulesPanel } from './classification/RulesPanel';
import { BackupPanel, MigrationGate } from './backup/BackupPanel';
import { financeDB, inspectDatabase, openFinanceDatabase, readGraph, legacyChanges, type Inspection } from './storage/database';
import { intakeOperation, type SaveResult } from './storage/finance-service';
import { IntakePanel } from './IntakePanel';
import { parseNotifications } from './parser';
import { cancelOCR, recognize, warmupOCR } from './ocr';
import { checkOfflineCache, registerPWA } from './pwa';
import { reviewQueue } from './accounting/review';
import { UIIcon } from './UIIcon';
import { version } from '../package.json';

type Tab = 'scan' | 'operations' | 'reports' | 'rules' | 'storage';
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить действие';

export default function App() {
  const [keyboard,setKeyboard]=useState(false);
  const [tab, setTab] = useState<Tab>('scan');
  const [scanView,setScanView]=useState<'home'|'review'>('home');
  const [automaticIntake,setAutomaticIntake]=useState(false);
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
  const [results, setResultState] = useState<Record<string, SaveResult>>({});
  const resultRows=useRef(results);
  function setResults(update:Record<string,SaveResult>|((rows:Record<string,SaveResult>)=>Record<string,SaveResult>)){const next=typeof update==='function'?update(resultRows.current):update;resultRows.current=next;setResultState(next);}
  const [drafts, setDraftState] = useState<Draft[]>([]);
  const draftRows=useRef(drafts);
  function setDrafts(update:Draft[]|((rows:Draft[])=>Draft[])){const next=typeof update==='function'?update(draftRows.current):update;draftRows.current=next;setDraftState(next);}
  const [saveFeedback,setSaveFeedback]=useState<SaveFeedback|null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ocrStatus, setOcrStatus] = useState('');
  const [notice, setNotice] = useState('');
  const [error,setErrorState]=useState('');
  const currentError=useRef(error);
  function setError(message:string){currentError.current=message;setErrorState(message);}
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
    return next;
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
    applyUpdate.current = registerPWA(refresh, () => setUpdateAvailable(true), () => setError('Не удалось подготовить автономный запуск. Проверьте раздел «Еще».'));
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
  useEffect(()=>{if(!notice)return;const id=setTimeout(()=>setNotice(''),2800);return()=>clearTimeout(id);},[notice]);
  function feedback() { setNotice(''); setError(''); }
  function patchDraft(id: string, patch: Partial<Draft>) {
    const draft=draftRows.current.find(d=>d.id===id);
    if(draft&&bankFieldsChanged(draft,patch)){
      setResults(rows=>{if(rows[id]?.status==='cancelled')return rows;const next={...rows};delete next[id];return next;});
      setUnknowns(rows=>({...rows,[id]:false}));setReviewed(rows=>({...rows,[id]:false}));
    }
    setDrafts(rows => rows.map(d => d.id === id ? patchIntakeDraft(d,patch) : d));
  }
  function setGroupDate(group:string,date:string){
    const next=fillMissingGroupDate(draftRows.current,group,date);
    for(const d of next){const old=draftRows.current.find(row=>row.id===d.id);if(old&&d.date!==old.date)patchDraft(d.id,{date:d.date});}
  }
  async function finishSaves(savedIds:string[],ruleSaved=false,failed=false) {
    const next=await reload();if(!next)return;
    if(savedIds.length){setNotice('');setSaveFeedback({key:crypto.randomUUID(),entries:savedIds.map(id=>savedEntry(next,id)),ruleSaved});}
    if(!failed&&!currentError.current&&(savedIds.length>0||Object.values(resultRows.current).some(r=>r.status==='replayed'))&&reviewQueue(next,draftRows.current,resultRows.current).total===0){setScanView('home');setTab('scan');}
  }
  function acceptResult(d:Draft,result:SaveResult){
    setResults(rows=>({...rows,[d.id]:result}));
    if(['saved','replayed'].includes(result.status))setDrafts(rows=>rows.filter(v=>v.id!==d.id));
  }
  async function applyAutomatic(items: Draft[],fromIntake=false) {
    setWorking(true);if(fromIntake)setAutomaticIntake(true);const savedIds:string[]=[];let failed=false;
    try {
      for (const d of items) {
        if (actions[d.id]) continue;
        let fact; try { fact = draftFact(d); } catch { continue; }
        const result = await intakeOperation(fact,{deliveryId:d.deliveryId ?? `manual:${d.id}`,safeToAuto:d.warnings.length===0});
        if(result.status==='saved'&&result.operationId)savedIds.push(result.operationId);
        acceptResult(d,result);
      }
    } catch (e) { failed=true;setError(`${messageOf(e)}${savedIds.length?` Уже сохранено: ${savedIds.length}.`:''}`); }
    finally {try{await finishSaves(savedIds,false,failed);}catch(e){setError(messageOf(e));}setWorking(false);if(fromIntake)setAutomaticIntake(false);}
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
      if(parsed.skippedSecrets||parsed.skippedNonOperations)setNotice('Небанковские сообщения исключены');
      void applyAutomatic(items,true);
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
      await applyAutomatic(collected,true);
    } catch (e) { if (token === run.current) setError(sources.length > 1
      ? `Не удалось обработать изображение ${processingIndex + 1} из ${sources.length}. Последующие изображения не обработаны; уже полученные результаты доступны для проверки. ${messageOf(e)}`
      : messageOf(e)); }
    finally { if (token === run.current) { setBusy(false); setOcrStatus(''); } }
  }
  async function stopOCR() {
    run.current++; setBusy(false); setOcrStatus('');
    await cancelOCR(); setNotice('Распознавание отменено.');
  }
  async function saveOne(d: Draft, defer = false, explicitAction?: RuleAction,rememberRule?:ClassificationRule) {
    if (d.warnings.length && !reviewed[d.id]) throw new Error('Подтвердите проверку неоднозначных банковских полей');
    const fact = draftFact(d);
    fact.quality = 'reviewed';
    const resolution = selectRule(fact,graph.rules,graph.localDirectory);
    const action = defer ? undefined : explicitAction ?? actions[d.id] ?? resolution.rule?.action;
    const result = await intakeOperation(fact,{deliveryId:d.deliveryId??`manual:${d.id}`,safeToAuto:false,manual:true,action,
      allowUnknown:defer||!!unknowns[d.id],allowDuplicate:d.allowDuplicate,...(rememberRule?{rememberRule,expectedRules:stableJSON(graph.rules)}:{})});
    acceptResult(d,result);
    return result;
  }
  async function saveDrafts(items = drafts.filter(d=>d.selected),defer = false, explicitAction?: RuleAction,rememberRule?:ClassificationRule,previousRuleSaved=false) {
    feedback(); if (!items.length) { setError('Выберите операции для сохранения.'); return; }
    setWorking(true);const savedIds:string[]=[];let failed=false,ruleSaved=previousRuleSaved;
    try {
      for(const d of items){const result=await saveOne(d,defer,explicitAction,rememberRule);if(result.status==='saved'&&result.operationId){savedIds.push(result.operationId);ruleSaved ||= !!result.ruleSaved;}}
      if(!savedIds.length&&previousRuleSaved){failed=true;setError('Правило сохранено. Операция не сохранена: проверьте вопросы в карточке. Повторите сохранение операции после уточнения.');}
    } catch(e){failed=true;setError(`${ruleSaved?'Правило сохранено. ':''}${messageOf(e)}${savedIds.length?` Уже сохранено: ${savedIds.length}.`:''}`);}
    finally {try{await finishSaves(savedIds,ruleSaved,failed);}catch(e){setError(messageOf(e));}setWorking(false);}
  }
  async function undoFeedback(){
    const current=saveFeedback;if(!current)return;setWorking(true);
    try{await undoSaved(current.entries);setSaveFeedback(value=>value?.key===current.key?null:value);await reload();setNotice('Сохранение отменено.');}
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
  const reviewing=scanView==='review'&&!automaticIntake&&!busy;
  const groups = [...new Set(drafts.map(d => d.group))];

  return <div className={`app ${tab==='storage'?'more-page':''}`}>
    <header className="header compact-header"><div className="header-top">
      <a className="brand" href="#" onClick={e=>{e.preventDefault();setTab('scan');setScanView('home');}} aria-label="Домашние финансы — начало"><img src={`${import.meta.env.BASE_URL}icons/logo.svg`} alt="" width="48" height="48"/><span>Домашние финансы<small>powered by Romanenkov N.</small></span></a>
      <button className="settings-button" aria-label="Настройки" onClick={()=>setTab('storage')}><UIIcon name="settings"/></button></div>
      <div className="header-meta"><span>PWA · {version}</span>{!online&&<span>Без интернета</span>}</div>
    </header>
    <main>
      {updateAvailable && <div className="update-banner" role="status"><div><strong>Доступна новая версия</strong><p>Обновите приложение, чтобы применить исправления. Сохраненные операции останутся в базе.</p></div><button className="primary" disabled={locked} onClick={activateUpdate}>Обновить приложение</button></div>}
      {notice && <div className="message success" role="status">{notice}</div>}
      {error && <div className="message error" role="alert">{error}</div>}

      {boot === 'checking' && <p role="status">Проверяем совместимость локальной базы…</p>}
      {boot === 'migration' && inspection && <MigrationGate inspection={inspection} onMigrate={finishMigration} onProblem={setError}/>}
      {boot === 'error' && <section className="panel"><p>База не изменена. Сохраните имеющиеся копии; очистка данных не требуется.</p><button className="secondary" onClick={()=>location.reload()}>Повторить проверку</button></section>}
      {boot === 'ready' && tab!=='storage' && legacyPending.length>0 && <p className="warning">Есть изменения из старого клиента: {legacyPending.length}. Проверьте раздел «Еще»; текущий учет не изменен.</p>}
      {boot === 'ready' && <div hidden={tab!=='scan'}>
        <IntakePanel locked={locked} collapsed={reviewing||automaticIntake||busy} onManual={addManual} onSelectImage={()=>fileInput.current?.click()} onText={parseText} onImages={async (files, deliveryId) => {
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
        {(automaticIntake||busy)&&<div className="intake-progress" role="status">{busy?`${ocrStatus} · ${progress}%`:'Проверяем операции…'}{busy&&<button className="text-button" onClick={stopOCR}>Отменить</button>}</div>}
        <section className="review-overview" hidden={reviewing||automaticIntake||busy}><button className="review-compact" onClick={()=>setScanView('review')}><span>Требуют проверки</span><strong>{queue.total}</strong><span aria-hidden="true">›</span></button><LastOperationCard graph={graph} disabled={locked} onOpen={id=>{setOperationFilter('all');setEditRequested(id);setTab('operations');}}/></section>
        <section className="results" hidden={!reviewing}>
          <button className="text-button" onClick={()=>setScanView('home')}>← Добавить операции</button>
          <div className="review-links">
          {queue.classification.length>0&&<button className="text-button" onClick={()=>{setOperationFilter('pending');setEditRequested(null);setTab('operations');}}>Ожидают классификации <strong>{queue.classification.length}</strong><span aria-hidden="true">›</span></button>}
          {queue.analytics.length>0&&<button className="text-button" onClick={()=>{setOperationFilter('analytics');setEditRequested(null);setTab('operations');}}>Неполная аналитика <strong>{queue.analytics.length}</strong><span aria-hidden="true">›</span></button>}
          </div><div className="section-heading"><h2>Проверка операций {drafts.length > 0 && <span className="count">{drafts.length}</span>}</h2></div>
          {queue.total === 0 && <div className="empty"><span aria-hidden="true">≋</span><h3>{scanned ? 'Не удалось выделить операции' : 'Здесь появятся операции'}</h3><p>После распознавания проверьте сумму, получателя, карту и дату. Полные однозначные операции с подтвержденным правилом сохраняются автоматически; остальные требуют проверки.</p></div>}
          <fieldset disabled={locked} className="plain-fieldset">
            {groups.map(group => <section key={group} className="draft-group">
              {drafts.filter(d=>d.group===group).length>1&&<div className="group-heading"><strong>{group}</strong>
                {drafts.filter(d=>d.group===group&&!validDate(d.date)).length>1&&<QuickDate value="" label={`Дата группы: ${group}`} onChange={date=>setGroupDate(group,date)}/>}
              </div>}
              {drafts.filter(d=>d.group===group).map((draft,index)=><ReviewCard key={draft.id} draft={draft} index={index} graph={graph}
                action={actions[draft.id]} onAction={action=>{setActions(rows=>({...rows,[draft.id]:action}));setUnknowns(rows=>({...rows,[draft.id]:false}));setResults(rows=>{if(rows[draft.id]?.status!=='review')return rows;const next={...rows};delete next[draft.id];return next;});}}
                allowUnknown={!!unknowns[draft.id]} onAllowUnknown={value=>setUnknowns(rows=>({...rows,[draft.id]:value}))}
                reviewed={!!reviewed[draft.id]} onReviewed={value=>setReviewed(rows=>({...rows,[draft.id]:value}))}
                onPatch={patch=>patchDraft(draft.id,patch)} onSave={rule=>void saveDrafts([draft],false,undefined,rule)} onDefer={()=>void saveDrafts([draft],true)}
                onRulesSaved={action=>{void reload();void saveDrafts([draft],false,action,undefined,true);}} result={results[draft.id]}/>)}
            </section>)}
          </fieldset>
          <button className="text-button add-manual" disabled={locked} onClick={addManual}>+ Добавить вручную</button>
          {drafts.length > 0 && <button className="secondary" disabled={locked} onClick={()=>void applyAutomatic(drafts)}>Проверить и применить правила</button>}
          {drafts.filter(d=>!['saved','replayed'].includes(results[d.id]?.status)).length > 1 && <div className="save-bar"><span>Выбрано: {drafts.filter(d => d.selected).length}</span><button className="primary" disabled={locked || !storageAvailable} onClick={()=>void saveDrafts()}>{working ? 'Сохраняем…' : 'Сохранить выбранные'}</button></div>}
        </section>
      </div>}

      {boot === 'ready' && tab === 'operations' && <OperationList key={`${editRequested??'list'}:${operationFilter}`} initialFilter={operationFilter} initialEditId={editRequested} graph={graph} onChanged={async()=>{await reload();}} onAdd={()=>{setTab('scan');setScanView('home');}}/>}
      {boot === 'ready' && <div hidden={tab!=='reports'}><ReportsPanel graph={graph} onChanged={async()=>{await reload();}} onEdit={id=>{setOperationFilter('all');setEditRequested(id);setTab('operations');}}/></div>}
      {boot === 'ready' && tab === 'rules' && <RulesPanel graph={graph} onChanged={async()=>{await reload();}}/>}

      {boot === 'ready' && tab === 'storage' && <div className="more-content">
        <BackupPanel graph={graph} legacyPending={legacyPending} onChanged={async()=>{await reload();}}/>
        <details className="diagnostics"><summary><UIIcon name="settings"/><span>Диагностика</span><span className="diagnostic-chevron">›</span></summary><div>
          <div className="status-row"><span>Файлы приложения и OCR</span><strong>{cached ? 'Сохранены' : 'Нужна проверка'}</strong></div>
          <div className="status-row"><span>Проверка запуска OCR</span><strong>{ocrReady ? 'Выполнена' : 'Не выполнена'}</strong></div>
          <button className="secondary full" disabled={locked} onClick={prepareOffline}>{checking ? `${ocrStatus} · ${progress}%` : 'Проверить автономную готовность'}</button>
          <div className="status-row"><span>Постоянное хранилище</span><strong>{persistent === true ? 'Предоставлено' : persistent === false ? 'Не предоставлено' : 'Не проверено'}</strong></div>
          <button className="secondary full" onClick={requestPersistence} disabled={locked || persistent === true}>Запросить постоянное хранилище</button>
          {install ? <button className="secondary full" disabled={locked} onClick={async()=>{try{await install.prompt();await install.userChoice;setInstall(null);}catch(e){setError(messageOf(e));}}}>Установить на главный экран</button>:<p className="field-note">Установка: меню Chrome → «Добавить на главный экран» → «Установить».</p>}
          {legacyPending.length>0&&<p className="field-note">Несверенные изменения прежнего клиента: {legacyPending.length}. Они включаются в полную резервную копию.</p>}
        </div></details>
      </div>}

    </main>
    {saveFeedback&&<SaveToast value={saveFeedback} working={working} onUndo={()=>void undoFeedback()} onHide={()=>setSaveFeedback(null)}/>}
    <nav className="bottom-nav" hidden={keyboard} aria-label="Разделы">{([['scan','Ввод'],['operations','Операции'],['reports','Отчеты'],['rules','Правила'],['storage','Еще']] as const).map(([id,title])=><button key={id} disabled={boot!=='ready'} aria-current={tab===id?'page':undefined} onClick={()=>{setEditRequested(null);setOperationFilter('all');if(id==='scan')setScanView('home');setTab(id);feedback();}}><UIIcon name={id}/><span>{title}</span></button>)}</nav>
  </div>;
}
