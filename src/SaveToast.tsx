import { useEffect, useRef, useState } from 'react';
import { money } from './domain';
import type { SaveFeedback } from './save-feedback';

export function SaveToast({value,working,onUndo,onHide}:{value:SaveFeedback;working:boolean;onUndo:()=>void;onHide:()=>void}){
 const [bottom,setBottom]=useState(88);
 const hide=useRef(onHide);hide.current=onHide;
 useEffect(()=>{const timer=setTimeout(()=>hide.current(),5000);return()=>clearTimeout(timer);},[value.key]);
 useEffect(()=>{
  const nav=document.querySelector('.bottom-nav');
  const position=()=>{const viewport=window.visualViewport;const keyboard=viewport?Math.max(0,window.innerHeight-viewport.height-viewport.offsetTop):0;const rect=nav?.getBoundingClientRect();const top=rect&&rect.height>0?rect.top:window.innerHeight;setBottom(Math.max(8,keyboard+8,window.innerHeight-top+8));};
  const observer=new ResizeObserver(position);if(nav)observer.observe(nav);position();window.addEventListener('resize',position);window.visualViewport?.addEventListener('resize',position);
  return()=>{observer.disconnect();window.removeEventListener('resize',position);window.visualViewport?.removeEventListener('resize',position);};
 },[]);
 const single=value.entries.length===1?value.entries[0]:null;
 return <aside className="save-toast" role="status" aria-live="polite" aria-atomic="true" style={{bottom}}>
  <strong className="save-toast-title"><span aria-hidden="true">✓</span>{value.ruleSaved?'Операция и правило сохранены':single?'Операция сохранена':`Сохранено операций: ${value.entries.length}`}</strong>
  {single?<><div className="save-toast-details"><span>{single.party}</span><strong>{money(single.amountMinor)}</strong></div><p>{single.category}{single.priority?` · ${single.priority}`:''}</p></>:value.ruleSaved&&<p>Сохранено операций: {value.entries.length}</p>}
  <button type="button" disabled={working} onClick={onUndo}>{working?'Отменяем…':'Отменить'}</button>
 </aside>;
}
