import { useEffect, useRef, useState } from 'react';
import { money } from '../domain';
import { categories } from '../accounting/model';
import { sum, type report, type ReportRow } from './projection';

type ReportData=ReturnType<typeof report>;
const colors=['#245b48','#5d927b','#a1b77a','#54778b','#91acb8','#b19670','#897e99','#b4a1b5','#618347','#97a78b','#74866f','#bcad89','#586957','#c3cdb3','#737777'];
const priorityNames=['Обязательные','Дополнительные','Не определено'];
const priorityColors=['#245b48','#a1b77a','#a58142'];
export function ExpenseStructure({data,onOpen}:{data:ReportData;onOpen:(title:string,rows:ReportRow[])=>void}){
 const [all,setAll]=useState(false);
 const rest=data.expenses.filter(r=>!Object.hasOwn(categories,r.categoryId??''));
 const groups=[...data.categories.map(g=>({...g,title:categories[g.key as keyof typeof categories]})),...(rest.length?[{key:'uncategorized',title:'Без статьи / прежняя статья',rows:rest,amount:sum(rest.map(r=>r.expenseEffectMinor))}]:[])];
 const active=groups.filter(g=>g.rows.length>0).sort((a,b)=>b.amount-a.amount||a.key.localeCompare(b.key)),visible=all?groups:active;
 const color=(key:string)=>{const index=active.findIndex(g=>g.key===key);return colors[(index<0?groups.findIndex(g=>g.key===key):index)%colors.length];};
 const ring=data.total>0&&active.every(g=>g.amount>=0);
 let at=0;const segments=active.filter(g=>g.amount>0).map(g=>{const from=at;at+=g.amount/data.total*100;return `${color(g.key)} ${from}% ${at}%`;});
 return <section className="panel expense-structure" aria-label="Структура расходов"><h3>Структура расходов</h3>
  {!active.length?<p className="chart-empty">Нет расходов за выбранный период</p>:<>
   <div className={`structure-layout ${ring?'':'without-ring'}`}>
    {ring&&<div className="expense-ring" role="img" aria-label="Доли статей в фактических расходах" style={{background:`conic-gradient(${segments.join(',')})`}}><span><strong>{active.length}</strong><small>статей</small></span></div>}
    <div className="expense-legend">{visible.map(g=><button key={g.key} className="legend-row" onClick={()=>onOpen(g.title,g.rows)}><span className="chart-dot" style={{background:color(g.key)}} aria-hidden="true"/><span>{g.title}<small>{money(g.amount)}{ring?` · ${(g.amount/data.total*100).toLocaleString('ru-RU',{maximumFractionDigits:1})}%`:''}</small></span></button>)}</div>
   </div>
   {!ring&&<p className="field-note">{data.total===0?'Итог равен нулю.':'Есть отрицательные суммы.'} Статьи показаны списком с учетом возвратов.</p>}
  </>}
  {all&&!active.length&&<div className="expense-legend">{groups.map(g=><button key={g.key} className="legend-row" onClick={()=>onOpen(g.title,g.rows)}><span>{g.title}<small>{money(g.amount)}</small></span></button>)}</div>}
  <button className="structure-toggle" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'Только статьи с операциями':'Показать все 14 статей'}<span aria-hidden="true">{all?'⌃':'⌄'}</span></button>
  {all&&<button className="report-row" onClick={()=>onOpen('Путешествия и отдых · в том числе',data.expenses.filter(r=>['E09','E12','E13','E14'].includes(r.categoryId??'')))}><span>Путешествия и отдых · в том числе</span><strong>{money(data.travel)}</strong></button>}
 </section>;
}
export function ExpenseDynamics({data,onOpen}:{data:ReportData;onOpen:(title:string,rows:ReportRow[])=>void}){
 const [available,setAvailable]=useState(300),container=useRef<HTMLDivElement>(null);
 const drawable=!!data.bounds&&data.bounds.from!==data.bounds.to;
 useEffect(()=>{const element=container.current;if(!element)return;const measure=()=>{if(element.clientWidth>0)setAvailable(element.clientWidth);};const observer=new ResizeObserver(measure);observer.observe(element);measure();return()=>observer.disconnect();},[drawable]);
 if(!data.bounds||data.bounds.from===data.bounds.to)return null;
 // Group already projected expense effects using the existing report priority groups.
 const priorities=new Map(data.priority.flatMap((g,index)=>g.rows.map(r=>[r.id,index] as const)));
 const bins=data.dynamics.items.map(bin=>({...bin,values:[0,1,2].map(key=>sum(bin.rows.filter(r=>priorities.get(r.id)===key).map(r=>r.expenseEffectMinor)))}));
 const showUnknown=data.priority[2].rows.length>0,series=showUnknown?[0,1,2]:[0,1];
 const values=bins.flatMap(b=>b.values);const max=Math.max(0,...values),min=Math.min(0,...values);const extent=max-min||1;
 const y=(value:number)=>20+(max-value)/extent*140,zero=y(0);const width=Math.max(available,bins.length*(showUnknown?7:5)+52),plotWidth=width-52,step=plotWidth/Math.max(1,bins.length),barWidth=Math.min(11,step/(series.length+1));
 const label=(key:string)=>data.dynamics.scale==='day'?key.slice(8):data.dynamics.scale==='month'?new Intl.DateTimeFormat('ru-RU',{month:'short'}).format(new Date(Number(key.slice(0,4)),Number(key.slice(5,7))-1,15)):key;
 return <details className="panel expense-dynamics"><summary>Динамика расходов</summary><p className="field-note">{data.dynamics.scale==='day'?'По дням':data.dynamics.scale==='month'?'По месяцам':'По годам'} · ₽</p>
  {!data.expenses.length?<p className="chart-empty">Нет расходов за выбранный период</p>:<>
   <div className="chart-scroll" ref={container} tabIndex={0} role="region" aria-label="График динамики расходов, прокрутка по горизонтали"><svg width={width} height="198" role="img" aria-label={`Динамика расходов ${data.dynamics.scale==='day'?'по дням':data.dynamics.scale==='month'?'по месяцам':'по годам'}`}>
    {[max,...(min<0&&max>0?[0]:[]),min].filter((v,i,a)=>a.indexOf(v)===i).map(v=><g key={v}><line x1="48" x2={width} y1={y(v)} y2={y(v)} stroke="#dce3d8"/><text x="43" y={y(v)+4} textAnchor="end">{(v/100).toLocaleString('ru-RU',{maximumFractionDigits:2,notation:Math.abs(v)>=100000?'compact':'standard'})}</text></g>)}
    {bins.map((bin,i)=><g key={bin.key}>{series.map((key,j)=>{const amount=bin.values[key];return <rect key={key} x={52+i*step+j*barWidth} y={Math.min(y(amount),zero)} width={Math.max(1,barWidth-1)} height={Math.abs(y(amount)-zero)} rx="2" fill={priorityColors[key]}><title>{bin.key} · {priorityNames[key]}: {money(amount)}</title></rect>;})}{(bins.length<=12||i%Math.ceil(bins.length/9)===0||i===bins.length-1)&&<text x={52+i*step+barWidth} y="181" textAnchor="middle">{label(bin.key)}</text>}</g>)}
   </svg></div><div className="chart-series">{series.map(key=><span key={key}><i className="chart-dot" style={{background:priorityColors[key]}}/>{priorityNames[key]}</span>)}</div>
  </>}
  <details className="dynamics-values"><summary>Суммы и операции по периодам</summary>{bins.map(bin=><div key={bin.key}><button className="report-row" onClick={()=>onOpen(bin.key,bin.rows)}><span>{bin.key}</span><strong>{money(bin.amount)}</strong></button><p className="field-note">{series.map(key=>`${priorityNames[key]}: ${money(bin.values[key])}`).join(' · ')}</p></div>)}</details>
 </details>;
}
