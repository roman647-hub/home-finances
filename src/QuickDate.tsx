import { useRef, useState } from 'react';
import { localCalendarDate } from './intake-ui';
export function QuickDate({value,onChange,label='Дата'}:{value:string;onChange:(date:string)=>void;label?:string}){
 const [calendar,setCalendar]=useState(false),input=useRef<HTMLInputElement>(null);
 function openCalendar(){setCalendar(true);requestAnimationFrame(()=>{input.current?.focus();try{input.current?.showPicker?.();}catch{/* The date input remains available when the native picker is unavailable. */}});}
 return <div className="quick-date"><span className="quick-date-label">{label}</span>
  <div className="quick-date-buttons" role="group" aria-label={`${label}: быстрый выбор`}>
   <button type="button" className="secondary" onClick={()=>onChange(localCalendarDate())}>Сегодня</button>
   <button type="button" className="secondary" onClick={()=>onChange(localCalendarDate(-1))}>Вчера</button>
   <button type="button" className="secondary" onClick={openCalendar}>Другая</button>
  </div>
  {(calendar||value)&&<input ref={input} type="date" aria-label={label} value={value} onChange={e=>onChange(e.target.value)}/>}
 </div>;
}
