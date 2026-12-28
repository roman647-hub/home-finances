import { useEffect, useState } from 'react';
import { money, parseAmount } from '../domain';
import { categories, economicLabels, type Decision, type Direction, type DirectoryEntry, type RuleAction, type Allocation } from '../accounting/model';

export const priorityLabels={priority:'Приоритетные',basic:'Основные',nonessential:'Неосновные',unknown:'Не определено'};
export const regularityLabels={recurring:'Регулярные',one_off:'Разовые',unknown:'Не определено'};
export const personalLabels={yes:'Да',no:'Нет',unknown:'Не определено'};
export function DecisionFields({decision:d,onChange,directory,direction='unknown',onlyMissing=false}: {
 decision:Decision;onChange:(d:Decision)=>void;directory:DirectoryEntry[];direction?:Direction;onlyMissing?:boolean;
}){
 const [expanded,setExpanded]=useState(false);
 const show=(key:keyof Decision)=>!onlyMissing||expanded||d[key]===undefined||d[key]===null;
 const patch=(p:Partial<Decision>)=>onChange({...d,...p});
 const expense=d.economicType==='expense';
 const accounts=directory.filter(e=>e.kind==='account'&&e.enabled&&e.confirmed);
 return <div className="decision-fields">
  {onlyMissing&&d.economicType&&<p className="field-note">{economicLabels[d.economicType]}{d.categoryId&&d.categoryId!=='SALARY'?` · ${categories[d.categoryId]}`:''} · {d.priority&&d.priority!=='not_applicable'?priorityLabels[d.priority]:''} {d.regularity&&d.regularity!=='not_applicable'?` · ${regularityLabels[d.regularity]}`:''} {d.personal&&d.personal!=='not_applicable'?` · Личные: ${personalLabels[d.personal]}`:''}</p>}
  <div className="fields">
   {show('economicType')&&<label>Экономическое назначение<select aria-label="Экономическое назначение" value={d.economicType??''} onChange={e=>{
    const type=e.target.value as Decision['economicType'];
    if(d.economicType&&type!==d.economicType&&!window.confirm('Смена назначения изменит применимость статьи и аналитических признаков. Подтвердить изменение этой части?'))return;
    const next:Decision={...d,economicType:type||null,categoryId:type==='salary'?'SALARY':null};
    if(type==='expense') {next.priority=undefined;next.regularity=undefined;next.personal=undefined;next.fundingSource=undefined;}
    else {delete next.priority;delete next.regularity;delete next.personal;delete next.fundingSource;}
    onChange(next);
   }}><option value="">Нужно уточнить</option>{Object.entries(economicLabels).filter(([k])=>k!=='purchase_refund').map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('categoryId')&&<label>Статья расходов<select aria-label="Статья расходов" value={d.categoryId??''} onChange={e=>patch({categoryId:(e.target.value||null) as Decision['categoryId']})}><option value="">Выберите статью</option>{Object.entries(categories).map(([k,v])=><option key={k} value={k}>{k} · {v}</option>)}</select></label>}
   {expense&&show('priority')&&<label>Приоритетность<select aria-label="Приоритетность" value={d.priority??''} onChange={e=>patch({priority:e.target.value as Decision['priority']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(priorityLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('regularity')&&<label>Регулярность<select aria-label="Регулярность" value={d.regularity??''} onChange={e=>patch({regularity:e.target.value as Decision['regularity']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(regularityLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('personal')&&<label>Личные расходы<select aria-label="Личные расходы" value={d.personal??''} onChange={e=>patch({personal:e.target.value as Decision['personal']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(personalLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('fundingSource')&&<label>Источник средств<select aria-label="Источник средств" value={d.fundingSource?.state==='unknown'?'unknown':d.fundingSource?.id??(d.fundingSource?.state==='known'?'label':'')} onChange={e=>{
    const id=e.target.value,entry=accounts.find(a=>a.id===id);
    patch({fundingSource:id==='unknown'?{state:'unknown',id:null,label:''}:entry?{state:'known',id:entry.id,label:entry.label}:{state:'known',id:null,label:''}});
   }}><option value="" disabled>Нужно уточнить</option><option value="unknown">Не определено</option><option value="label">Указать название</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>}
   {expense&&d.fundingSource?.state==='known'&&!d.fundingSource.id&&<label>Название источника<input maxLength={160} value={d.fundingSource.label} onChange={e=>patch({fundingSource:{state:'known',id:null,label:e.target.value}})}/></label>}
   {(d.economicType||!onlyMissing)&&(direction==='unknown'||!onlyMissing||expanded)&&<label>Направление<select aria-label="Направление" value={d.direction??direction} onChange={e=>patch({direction:e.target.value as Direction})}><option value="unknown">Не определено</option><option value="out">Исходящее</option><option value="in">Входящее</option></select></label>}
   {d.economicType==='internal_transfer'&&<><label>Со счета<select aria-label="Со счета" value={d.fromAccountId??''} onChange={e=>patch({fromAccountId:e.target.value||null})}><option value="">Выберите</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label><label>На счет<select aria-label="На счет" value={d.toAccountId??''} onChange={e=>patch({toAccountId:e.target.value||null})}><option value="">Выберите</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label></>}
  </div>
  {(!onlyMissing||expanded)&&<div className="fields optional-fields"><label>Объект (необязательно)<input value={d.object??''} maxLength={160} onChange={e=>patch({object:e.target.value})}/></label><label>Назначение (необязательно)<input value={d.purpose??''} maxLength={160} onChange={e=>patch({purpose:e.target.value})}/></label><label className="wide">Комментарий (необязательно)<textarea rows={2} maxLength={500} value={d.comment??''} onChange={e=>patch({comment:e.target.value})}/></label></div>}
  {onlyMissing&&<button type="button" className="text-button" onClick={()=>setExpanded(!expanded)}>{expanded?'Свернуть заполненные поля':'Изменить заполненные поля / добавить комментарий'}</button>}
 </div>;
}
function PartAmount({amount,onChange}:{amount:number|null;onChange:(amount:number)=>void}){
 const [text,setText]=useState(amount?(amount/100).toFixed(2):''),[focused,setFocused]=useState(false);
 useEffect(()=>{if(!focused)setText(amount?(amount/100).toFixed(2):'');},[amount,focused]);
 return <label>Сумма части, ₽<input inputMode="decimal" value={text} onFocus={()=>setFocused(true)} onChange={e=>{setText(e.target.value);onChange(parseAmount(e.target.value)??0);}} onBlur={()=>setFocused(false)}/></label>;
}
export function ActionFields({action,onChange,directory,direction,onlyMissing=false,feeMinor,allowSplit=false}: {
 action:RuleAction;onChange:(a:RuleAction)=>void;directory:DirectoryEntry[];direction:Direction;onlyMissing?:boolean;feeMinor?:number|null;allowSplit?:boolean;
}){
 return <div className="classification-action">
  {action.principal.map((p,i)=><section className="allocation-editor" key={i}>
   <h4>{action.principal.length>1?`Часть ${i+1}`:'Основная сумма'}</h4>
   {action.principal.length>1&&<PartAmount amount={p.amountMinor} onChange={amountMinor=>onChange({...action,principal:action.principal.map((v,n)=>n===i?{...v,amountMinor}:v)})}/>}
   <DecisionFields decision={p.decision} directory={directory} direction={direction} onlyMissing={onlyMissing} onChange={d=>onChange({...action,principal:action.principal.map((v,n)=>n===i?{...v,decision:d}:v)})}/>
   {allowSplit&&action.principal.length>1&&<button type="button" className="text-button danger" onClick={()=>{if(action.principal.length===2&&!window.confirm('Оставшаяся часть будет относиться ко всей основной сумме. Продолжить?'))return;const parts=action.principal.filter((_,n)=>n!==i);if(parts.length===1)parts[0]={...parts[0],amountMinor:null};onChange({...action,principal:parts});}}>Убрать часть</button>}
  </section>)}
  {allowSplit&&action.principal.length<30&&<button type="button" className="secondary" onClick={()=>onChange({...action,principal:[...action.principal.map(p=>({...p,amountMinor:p.amountMinor??0})),{amountMinor:0,decision:{direction}}]})}>Добавить часть</button>}
  {(!!feeMinor||action.fee)&&<section className="allocation-editor fee-editor"><h4>Комиссия{feeMinor?` · ${money(feeMinor)}`:''}</h4><DecisionFields decision={action.fee??{}} directory={directory} direction="out" onlyMissing={onlyMissing} onChange={fee=>onChange({...action,fee})}/></section>}
 </div>;
}
export function AllocationSummary({part:a}:{part:Allocation}){
 return <p className={`allocation-summary ${a.classificationStatus}`}>
  <strong>{a.component==='fee'?'Комиссия':'Основная часть'} · {money(a.amountMinor)}</strong> — {a.economicType?economicLabels[a.economicType]:'Ожидает классификации'}
  {a.categoryId&&a.categoryId!=='SALARY'?` · ${categories[a.categoryId]}`:''}
  {a.economicType==='expense'?` · ${priorityLabels[a.priority as keyof typeof priorityLabels]} · ${regularityLabels[a.regularity as keyof typeof regularityLabels]} · Личные: ${personalLabels[a.personal as keyof typeof personalLabels]}`:''}
 </p>;
}
