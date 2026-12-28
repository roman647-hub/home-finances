import { useEffect, useRef, useState, type ReactNode } from 'react';
import { acknowledgeShare, receiveSharedInput } from './share-client';
import { MAX_TEXT, SHARE_TTL, validateImages, type SharedPayload } from './share-intake';

function Thumbnail({ file, index }: { file: File; index: number }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const next = URL.createObjectURL(file); setUrl(next); return () => URL.revokeObjectURL(next); }, [file]);
  return <img src={url} alt={`Полученное изображение ${index + 1}`} />;
}

export function IntakePanel({ locked, onText, onImages, onManual, onSelectImage, children, collapsed=false }: {
  locked: boolean; onText: (text: string, deliveryId?: string) => void; onImages: (files: File[], deliveryId?: string) => Promise<void>;
  onManual:()=>void;onSelectImage:()=>void;children:ReactNode;collapsed?:boolean;
}) {
  const [mode,setMode]=useState<'text'|'image'|null>(null);
  const textInput=useRef<HTMLTextAreaElement>(null);
  const pendingText=useRef<{text:string;id:string}|null>(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const incoming = useRef<Promise<SharedPayload> | null>(null);
  const shareId = useRef<string | null>(null);
  const accepted = useRef(false);
  const latest = useRef({ onText, locked });
  latest.current = { onText, locked };

  useEffect(() => {
    const url = new URL(location.href);
    const id = shareId.current ?? url.searchParams.get('share');
    const failed = url.searchParams.has('share-error');
    url.searchParams.delete('share'); url.searchParams.delete('share-error');
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    if (failed) setProblem('Не удалось принять данные. Нужен текст SMS или до трех PNG/JPG/WebP. Повторите отправку или вставьте SMS.');
    if (!id) return;
    shareId.current = id;
    incoming.current ??= receiveSharedInput(id);
    let active = true;
    void incoming.current.then(payload => {
      if (!active || accepted.current) return;
      accepted.current = true;
      incoming.current = null; // do not retain the resolved promise/raw SMS
      validateImages(payload.files);
      setFiles(payload.files);
      if (payload.text.trim()) {
        if (latest.current.locked) {
          pendingText.current={text:payload.text,id};
          setStatus('Текст получен. Завершите текущее действие и нажмите «Разобрать текст SMS».');
        } else {
          latest.current.onText(payload.text, id); // direct parser path, never OCR
          setStatus('Текст получен через «Поделиться» и разобран без OCR.');
        }
      } else setStatus('Изображения получены. Запустите распознавание для проверки.');
      void acknowledgeShare(id).catch(() => { /* RAM expires; do not retry parsing. */ });
    }).catch(() => { if (active) setProblem('Данные приема недоступны или время истекло. Повторите «Поделиться» или вставьте SMS.'); });
    return () => { active = false; };
    // The intake is applied once; later form edits must not replay the delivery.
  }, []);

  useEffect(()=>{if(!locked&&pendingText.current){const pending=pendingText.current;pendingText.current=null;onText(pending.text,pending.id);setStatus('Текст получен через «Поделиться» и разобран без OCR.');}},[locked,onText]);
  useEffect(()=>{if(mode==='text'&&!collapsed)textInput.current?.focus();},[mode,collapsed]);

  useEffect(() => {
    if (!files.length) return;
    const timer = setTimeout(() => { setFiles([]); setStatus('Время хранения изображений в памяти истекло. При необходимости отправьте их повторно.'); }, SHARE_TTL);
    return () => clearTimeout(timer);
  }, [files]);

  async function paste() {
    setProblem('');
    try {
      if (!navigator.clipboard?.readText) throw new Error();
      const value = await navigator.clipboard.readText();
      if (value.length > MAX_TEXT) { setProblem('В буфере больше 32 000 символов. Вставьте только нужные SMS.'); return; }
      setText(value);
    } catch { setProblem('Чтение буфера недоступно. Нажмите на поле и выберите системную команду «Вставить».'); }
  }
  return <section className={`panel text-intake ${collapsed?'intake-collapsed':''}`} aria-labelledby="text-intake-heading" hidden={collapsed&&!status&&!problem&&!files.length}>
    <div hidden={collapsed}>
    <h2 id="text-intake-heading">Добавить операции</h2>
    <div className="intake-actions"><button className="primary" disabled={locked} onClick={()=>{setMode('text');textInput.current?.focus();}}>Вставить SMS</button><button className="secondary" disabled={locked} onClick={()=>{setMode('image');onSelectImage();}}>Выбрать скриншот <span aria-hidden="true">›</span></button><button className="secondary" disabled={locked} onClick={onManual}>+ Добавить вручную</button></div>
    <p className="field-note">SMS также можно передать через «Поделиться».</p>
    <div hidden={mode!=='text'} className="inline-intake">
    <label htmlFor="sms-text">Вставьте одно или несколько банковских SMS</label>
    <textarea ref={textInput} id="sms-text" value={text} maxLength={MAX_TEXT} rows={4} disabled={locked}
      autoComplete="off" spellCheck={false} onChange={e => setText(e.target.value)} />
    <div className="actions">
      <button className="primary" disabled={locked || !text.trim()} onClick={() => {
        const value = text; setText(''); setStatus(''); setProblem(''); onText(value);
      }}>Разобрать текст SMS</button>
      <button className="secondary" disabled={locked} onClick={paste}>Вставить из буфера</button>
      <button className="text-button" disabled={locked} onClick={() => {setText('');setMode(null);}}>Отмена</button>
    </div></div>
    <div hidden={mode!=='image'} className="inline-intake">{children}</div>
    </div>
    {status && <p role="status" className="field-note">{status}</p>}
    {problem && <p role="alert" className="warning">{problem}</p>}
    {files.length > 0 && <div className="shared-images">
      <h3>Изображения через «Поделиться»: {files.length}</h3>
      <p className="field-note">Если текст уже разобран, OCR этих изображений может дать те же операции. Запускайте его только для дополнительной проверки.</p>
      <div className="shared-thumbnails">{files.map((f, i) => <Thumbnail file={f} index={i} key={i} />)}</div>
      <div className="actions"><button className="primary" disabled={locked} onClick={async () => {
        const batch = files; setFiles([]); await onImages(batch, shareId.current ?? undefined);
      }}>Распознать полученные изображения</button>
        <button className="secondary" disabled={locked} onClick={() => setFiles([])}>Убрать изображения</button></div>
    </div>}
  </section>;
}
