import { useEffect, useRef, useState } from 'react';
import { decodeBackup, encodeBackup, MAX_BACKUP_SIZE, planRestore } from './backup';
import { bankLabels, emptyDraft, fingerprint, fromOperation, money, operationLabels, toOperation, validateDraft, type Draft, type Operation } from './domain';
import { IntakePanel } from './IntakePanel';
import { parseNotifications } from './parser';
import { cancelOCR, recognize, warmupOCR } from './ocr';
import { checkOfflineCache, registerPWA } from './pwa';
import { db, restoreOperations, saveOperations, updateOperation } from './storage';
import { version } from '../package.json';

type Tab = 'scan' | 'operations' | 'storage';
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить действие';

function DraftFields({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
  return <div className="fields">
    {draft.bankType && ['sbp_payment', 'transfer', 'debit'].includes(draft.bankType)
      ? <label>Тип операции<input readOnly value={bankLabels[draft.bankType]} /></label>
      : <label>Тип операции<select value={draft.type} onChange={e => {
        const type = e.target.value as Draft['type'];
        onChange({ type, bankType: draft.bankType ? type === 'income' ? 'incoming' : type === 'withdrawal' ? 'withdrawal' : 'payment' : undefined });
      }}>
      <option value="expense">Оплата</option><option value="income">Поступление</option><option value="withdrawal">Снятие наличных</option>
    </select></label>}
    <label>Сумма, ₽<input inputMode="decimal" value={draft.amount} onChange={e => onChange({ amount: e.target.value })} placeholder="0,00" /></label>
    <label>Дата<input type="date" value={draft.date} onChange={e => onChange({ date: e.target.value })} /></label>
    <label>Время операции<input type="time" value={draft.time} onChange={e => onChange({ time: e.target.value })} /></label>
    <label className="wide">Получатель / отправитель<input maxLength={160} value={draft.party} onChange={e => onChange({ party: e.target.value })} placeholder="Название или имя" /></label>
    <label className="wide">Карта / счет<input value={draft.account} maxLength={5} onChange={e => onChange({ account: e.target.value })} placeholder="*1234" /></label>
    {draft.bankType && <p className="field-note wide">Банковский тип: {bankLabels[draft.bankType]}{draft.accountKind ? ` · ${draft.accountKind === 'card' ? 'карта' : 'счет'}` : ''}</p>}
    {draft.feeAmount !== undefined && <label className="wide">Комиссия, ₽<input inputMode="decimal" value={draft.feeAmount} onChange={e => onChange({ feeAmount: e.target.value })} placeholder="Проверьте комиссию" /></label>}
  </div>;
}

export default function App() {
  const [tab, setTab] = useState<Tab>('scan');
  const [operations, setOperations] = useState<Operation[]>([]);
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
  const [editing, setEditing] = useState<Draft | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [restore, setRestore] = useState<Operation[] | null>(null);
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
    const rows = await db.operations.toArray();
    setOperations(rows.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)));
  };

  useEffect(() => {
    reload().catch(() => { setStorageAvailable(false); setError('Локальная база недоступна. Откройте приложение вне приватного режима и проверьте настройки браузера.'); });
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
      navigator.serviceWorker?.removeEventListener('controllerchange', refresh);
      window.removeEventListener('online', connection); window.removeEventListener('offline', connection);
      window.removeEventListener('beforeinstallprompt', installable);
    };
  }, []);

  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function feedback() { setNotice(''); setError(''); }
  function patchDraft(id: string, patch: Partial<Draft>) {
    setDrafts(rows => rows.map(d => d.id === id ? { ...d, ...patch } : d));
  }
  function duplicate(draft: Draft) {
    if (validateDraft(draft).length) return false;
    const print = fingerprint(toOperation(draft));
    return operations.some(op => op.id !== draft.id && fingerprint(op) === print);
  }
  function parseText(text: string) {
    if (drafts.length && !window.confirm('Заменить текущие несохраненные результаты разбором текста SMS?')) return;
    feedback();
    try {
      const parsed = parseNotifications(text);
      setDrafts(parsed.drafts); setScanned(true);
      setNotice(`Без OCR. Найдено операций: ${parsed.drafts.length}. Укажите дату и проверьте поля.${parsed.skippedSecrets ? ' Сообщения с кодами исключены.' : ''}${parsed.skippedNonOperations ? ' Неоперационные сообщения исключены.' : ''}`);
    } catch { setError('Не удалось разобрать ввод. Вставьте только банковские SMS, не более 32 000 символов.'); }
  }
  async function startOCR(batch?: File[]) {
    const sources = batch ?? (file ? [file] : []);
    if (!sources.length) return;
    feedback(); setBusy(true); setProgress(0); setScanned(false);
    const token = ++run.current;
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
      collected.push(...parsed.drafts.map(d => sources.length > 1 ? { ...d, group: `Изображение ${i + 1} · ${d.group}` } : d));
      setDrafts([...collected]); setScanned(true);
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
    } catch (e) { if (token === run.current) setError(sources.length > 1
      ? `Не удалось обработать изображение ${processingIndex + 1} из ${sources.length}. Последующие изображения не обработаны; уже полученные результаты доступны для проверки. ${messageOf(e)}`
      : messageOf(e)); }
    finally { if (token === run.current) { setBusy(false); setOcrStatus(''); } }
  }
  async function stopOCR() {
    run.current++; setBusy(false); setOcrStatus('');
    await cancelOCR(); setNotice('Распознавание отменено.');
  }
  async function saveDrafts() {
    feedback();
    const selected = drafts.filter(d => d.selected);
    if (!selected.length) { setError('Выберите операции для сохранения.'); return; }
    const invalid = selected.find(d => validateDraft(d).length);
    if (invalid) { setError(`Проверьте «${invalid.party || 'операция'}»: ${validateDraft(invalid).join('. ')}.`); return; }
    setWorking(true);
    try {
      const result = await saveOperations(selected.map(d => ({ operation: toOperation(d), allowDuplicate: d.allowDuplicate })));
      setDrafts(rows => rows.map(d => d.selected ? { ...d, selected: false } : d));
      await reload();
      setNotice(`Сохранено: ${result.saved}.${result.skipped ? ` Повторов пропущено: ${result.skipped}.` : ''}`);
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  async function commitEdit() {
    if (!editing) return;
    feedback(); setWorking(true);
    try {
      const existing = operations.find(op => op.id === editing.id);
      if (!existing) throw new Error('Операция уже удалена');
      await updateOperation(toOperation(editing, existing), editing.allowDuplicate);
      await reload(); setEditing(null); setNotice('Изменения сохранены.');
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  async function removeOperation(id: string) {
    feedback(); setWorking(true);
    try { await db.operations.delete(id); await reload(); setDeleteId(null); setNotice('Операция удалена.'); }
    catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  async function exportBackup() {
    feedback(); setWorking(true);
    try {
      const blob = new Blob([encodeBackup(await db.operations.toArray())], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url;
      a.download = `home-finances-${new Date().toISOString().slice(0, 10)}.json`;
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setNotice('Файл резервной копии подготовлен для скачивания.');
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  async function readBackup(source: File) {
    feedback(); setRestore(null); setWorking(true);
    try {
      if (source.size > MAX_BACKUP_SIZE) throw new Error('Файл больше 8 МБ');
      setRestore(decodeBackup(await source.text()));
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  async function restoreBackup() {
    if (!restore) return;
    feedback(); setWorking(true);
    try {
      const result = await restoreOperations(restore);
      await reload(); setRestore(null);
      setNotice(`Восстановлено: ${result.saved}. Повторов пропущено: ${result.skipped}.`);
    } catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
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
    if ((drafts.length || editing || restore) && !window.confirm('Страница перезапустится. Несохраненные правки будут потеряны. Сохраненные операции останутся в базе. Обновить приложение?')) return;
    feedback(); setWorking(true);
    try { await applyUpdate.current(true); }
    catch (e) { setError(messageOf(e)); }
    finally { setWorking(false); }
  }
  const locked = busy || working || checking;
  const groups = [...new Set(drafts.map(d => d.group))];
  const restoreDuplicates = restore ? planRestore(restore, operations).skipped : 0;

  return <div className="app">
    <header className="header">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); setTab('scan'); }} aria-label="Домашние финансы — начало">
        <span className="brand-icon" aria-hidden="true">₽</span><span>домашние<span className="brand-small">финансы</span></span>
      </a>
      <span className="local-badge"><span />{online ? 'На устройстве' : 'Без интернета'} · {version}</span>
    </header>

    <main>
      <div className="intro"><span className="eyebrow">ЛИЧНОЕ • ЛОКАЛЬНОЕ</span>
        <h1>{tab === 'scan' ? 'Из уведомлений —\nв порядок.' : tab === 'operations' ? 'Ваши операции.' : 'Все остается\nу вас.'}</h1>
        <p>{tab === 'scan' ? 'Вставьте текст SMS или загрузите скриншот. Проверьте результат и сохраните нужные операции.'
          : tab === 'operations' ? 'Подтвержденные записи хранятся в этом браузере на этом устройстве.'
          : 'Автономная работа и резервная копия вашей базы.'}</p>
      </div>

      <nav className="tabs" aria-label="Разделы">
        {([['scan', 'Распознавание'], ['operations', 'Операции'], ['storage', 'Хранение']] as const).map(([id, title]) =>
          <button key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => { setTab(id); feedback(); }}>{title}{id === 'operations' && <span className="count">{operations.length}</span>}</button>)}
      </nav>

      {updateAvailable && <div className="update-banner" role="status"><div><strong>Доступна новая версия</strong><p>Обновите приложение, чтобы применить исправления. Сохраненные операции останутся в базе.</p></div><button className="primary" disabled={locked} onClick={activateUpdate}>Обновить приложение</button></div>}
      {notice && <div className="message success" role="status">{notice}</div>}
      {error && <div className="message error" role="alert">{error}</div>}

      {tab === 'scan' && <>
        <IntakePanel locked={locked} onText={parseText} onImages={async files => {
          if (drafts.length && !window.confirm('Заменить несохраненные результаты распознаванием изображений?')) return;
          setDrafts([]); await startOCR(files);
        }} />
        <section className="panel upload-panel">
          <div className="section-heading"><h2>Скриншот SMS</h2><span className="step">01 / ЗАГРУЗКА</span></div>
          <input ref={fileInput} id="screenshot" className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" disabled={locked}
            onChange={e => {
              const next = e.target.files?.[0]; e.target.value = ''; if (!next) return;
              feedback();
              if (!['image/png', 'image/jpeg', 'image/webp'].includes(next.type)) { setError('Выберите PNG, JPG или WebP.'); return; }
              if (next.size > 20 * 1024 * 1024) { setError('Скриншот должен быть меньше 20 МБ.'); return; }
              if (drafts.length && !window.confirm('Заменить текущий скриншот и несохраненные результаты?')) return;
              setFile(next); setDrafts([]); setScanned(false);
            }} />
          {!preview ? <button className="upload-zone" onClick={() => fileInput.current?.click()} disabled={locked}>
            <span className="upload-icon" aria-hidden="true">↗</span><strong>Выбрать скриншот</strong><span>Из галереи · PNG, JPG, WebP</span>
          </button> : <div className="preview-layout">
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
        </section>

        <section className="results">
          <div className="section-heading"><h2>Проверка операций {drafts.length > 0 && <span className="count">{drafts.length}</span>}</h2><span className="step">02 / ПРОВЕРКА</span></div>
          {drafts.length === 0 && <div className="empty"><span aria-hidden="true">≋</span><h3>{scanned ? 'Не удалось выделить операции' : 'Здесь появятся операции'}</h3><p>После распознавания проверьте сумму, получателя, карту и дату. В базу попадет только то, что вы подтвердите.</p></div>}
          <fieldset disabled={locked} className="plain-fieldset">
            {groups.map(group => <section key={group} className="draft-group">
              <div className="group-heading"><strong>{group}</strong><label>Дата для этой группы<input type="date" aria-label={`Дата группы: ${group}`} onChange={e => {
                const date = e.target.value; setDrafts(rows => rows.map(d => d.group === group ? { ...d, date } : d));
              }} /></label></div>
              {drafts.filter(d => d.group === group).map((draft, index) => {
                const isDuplicate = duplicate(draft);
                const issues = validateDraft(draft);
                return <article className={`panel draft ${draft.selected ? '' : 'unselected'}`} key={draft.id}>
                  <div className="draft-heading"><label className="checkbox"><input type="checkbox" checked={draft.selected} onChange={e => patchDraft(draft.id, { selected: e.target.checked })} /><strong>Операция {index + 1}</strong></label><span className={`tag ${draft.type}`}>{draft.bankType ? bankLabels[draft.bankType] : operationLabels[draft.type]}</span></div>
                  {draft.warnings.map(w => <p className="warning" key={w}>{w}</p>)}
                  <DraftFields draft={draft} onChange={patch => patchDraft(draft.id, patch)} />
                  {issues.length > 0 && <p className="field-note">{issues.join(' · ')}</p>}
                  {isDuplicate && <p className="warning">Похожая операция уже сохранена. По умолчанию повтор будет пропущен.</p>}
                  <label className="checkbox duplicate-option"><input type="checkbox" checked={draft.allowDuplicate} onChange={e => patchDraft(draft.id, { allowDuplicate: e.target.checked })} />Это отдельная операция, разрешить совпадение</label>
                </article>;
              })}
            </section>)}
          </fieldset>
          <button className="text-button add-manual" disabled={locked} onClick={() => { setDrafts(rows => [...rows, emptyDraft()]); }}>+ Добавить вручную</button>
          {drafts.length > 0 && <div className="save-bar"><span>Выбрано: {drafts.filter(d => d.selected).length}</span><button className="primary" disabled={locked || !storageAvailable} onClick={saveDrafts}>{working ? 'Сохраняем…' : 'Сохранить выбранные'}</button></div>}
        </section>
      </>}

      {tab === 'operations' && <section>
        <div className="section-heading"><h2>Сохраненные записи</h2><span className="step">{operations.length} ШТ.</span></div>
        {operations.length === 0 && <div className="panel empty"><span aria-hidden="true">≋</span><h3>Пока нет операций</h3><p>Начните со скриншота или добавьте запись вручную в разделе «Распознавание».</p><button className="secondary" onClick={() => setTab('scan')}>Добавить операции</button></div>}
        <div className="operation-list">{operations.map(op => <article className="panel operation" key={op.id}>
          {editing?.id === op.id ? <>
            <h3>Редактирование операции</h3><fieldset disabled={locked} className="plain-fieldset"><DraftFields draft={editing} onChange={patch => setEditing({ ...editing, ...patch })} />
              <label className="checkbox duplicate-option"><input type="checkbox" checked={editing.allowDuplicate} onChange={e => setEditing({ ...editing, allowDuplicate: e.target.checked })} />Разрешить совпадение с другой операцией</label></fieldset>
            <div className="actions"><button className="primary" disabled={locked} onClick={commitEdit}>Сохранить</button><button className="secondary" disabled={locked} onClick={() => setEditing(null)}>Отмена</button></div>
          </> : <>
            <div className="operation-top"><span className={`operation-symbol ${op.type}`} aria-hidden="true">{op.type === 'income' ? '↙' : '↗'}</span><div className="operation-party"><h3>{op.party}</h3><span>{op.date.split('-').reverse().join('.')} · {op.time}</span></div><strong className={`amount ${op.type}`}>{op.type === 'income' ? '+' : '−'}{money(op.amountMinor)}</strong></div>
            <div className="operation-bottom"><span>{operationLabels[op.type]} · {op.account}</span><div className="actions"><button className="text-button" disabled={locked} onClick={() => { setEditing(fromOperation(op)); setDeleteId(null); }}>Изменить</button><button className="text-button danger" disabled={locked} onClick={() => setDeleteId(op.id)}>Удалить</button></div></div>
            {deleteId === op.id && <div className="delete-confirm"><p>Удалить эту операцию?</p><button className="danger-button" disabled={locked} onClick={() => removeOperation(op.id)}>Да, удалить</button><button className="secondary" disabled={locked} onClick={() => setDeleteId(null)}>Отмена</button></div>}
          </>}
        </article>)}</div>
      </section>}

      {tab === 'storage' && <div className="storage-grid">
        <section className="panel"><span className="eyebrow">АВТОНОМНЫЙ РЕЖИМ</span><h2>Готовность к работе</h2>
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
        <section className="panel backup-panel"><span className="eyebrow">РЕЗЕРВНАЯ КОПИЯ</span><h2>Сохранить и восстановить</h2>
          <p className="muted">Обычный JSON без пароля. В нем даты, суммы, контрагенты и маски карт. Скриншотов и полного текста SMS в копии нет.</p>
          <div className="backup-actions"><button className="primary" disabled={locked || !storageAvailable} onClick={exportBackup}>Скачать копию</button>
            <label className={`secondary file-button ${locked ? 'disabled' : ''}`}>Выбрать копию<input type="file" accept=".json,application/json" disabled={locked} onChange={e => { const source = e.target.files?.[0]; e.target.value = ''; if (source) void readBackup(source); }} /></label></div>
          {restore && <div className="restore-preview"><h3>В файле операций: {restore.length}</h3><p>Совпадений с текущей базой: {restoreDuplicates}. Повторы будут пропущены, существующие записи останутся без изменений.</p>
            <div className="actions"><button className="primary" disabled={locked || !storageAvailable} onClick={restoreBackup}>Подтвердить восстановление</button><button className="secondary" disabled={locked} onClick={() => setRestore(null)}>Отмена</button></div></div>}
        </section>
      </div>}
      <footer><span className="footer-mark" aria-hidden="true">◈</span> Без аккаунта. Без облака. Под вашим контролем.<span className="version">Прототип · {version}</span></footer>
    </main>
  </div>;
}
