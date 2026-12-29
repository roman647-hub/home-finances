import { useEffect, useState } from 'react';
import { money, parseAmount } from '../domain';
import { categories, economicLabels, categoryLabel, legacyTravel, type Decision, type Direction, type DirectoryEntry, type RuleAction, type Allocation } from '../accounting/model';

export const priorityLabels:Record<string,string>={mandatory:'Обязательные',additional:'Дополнительные',unknown:'Не определено'};
const priorityLabel=(value:string)=>priorityLabels[value]??'Прежний тестовый приоритет — выбрать заново';
export const regularityLabels={recurring:'Регулярные',one_off:'Разовые',unknown:'Не определено'};
export const personalLabels={yes:'Да',no:'Нет',unknown:'Не определено'};
export function ChoiceField({label,value,labels,onChange}:{label:string;value?:string;labels:Record<string,string>;onChange:(value:string|undefined)=>void}){
 const [open,setOpen]=useState(false);
 return <div className="choice-field" role="group" aria-label={label}><div className="choice-heading"><span>{label}</span><button type="button" className="choice-more" aria-expanded={open} aria-label={`${label}: ${value===undefined?'Уточнять':value==='unknown'?'Не определено':'еще значения'}`} onClick={()=>setOpen(!open)}>{value===undefined?'Уточнять':value==='unknown'?'Не определено':'Еще'} ⌄</button></div>
 <div className="choice-buttons">{Object.entries(labels).filter(([k])=>k!=='unknown').map(([key,title])=><button type="button" key={key} aria-label={title} aria-pressed={value===key} onClick={()=>{onChange(key);setOpen(false);}}>{title==='Приоритетные'?'Приор.':title==='Неосновные'?'Неосн.':title}</button>)}</div>
 {open&&<div className="choice-other">{([[undefined,'Уточнять'],['unknown','Не определено']] as const).map(([key,title])=><button key={title} type="button" aria-pressed={value===key} onClick={()=>{onChange(key);setOpen(false);}}>{title}</button>)}</div>}</div>;
}
export function DecisionFields({decision:d,onChange,directory,direction='unknown',onlyMissing=false,view='full',compact=false}: {
 decision:Decision;onChange:(d:Decision)=>void;directory:DirectoryEntry[];direction?:Direction;onlyMissing?:boolean;view?:'full'|'simple'|'advanced';compact?:boolean;
}){
 const [expanded,setExpanded]=useState(false);
 const show=(key:keyof Decision)=>(view!=='advanced'||!['categoryId','priority','regularity','personal'].includes(key))&&(!onlyMissing||expanded||d[key]===undefined||d[key]===null||key==='categoryId'&&legacyTravel(d)||key==='priority'&&!!d.priority&&!Object.hasOwn(priorityLabels,d.priority));
 const patch=(p:Partial<Decision>)=>{const next={...d,...p};for(const key of Object.keys(p) as (keyof Decision)[])if(p[key]===undefined)delete next[key];onChange(next);};
 const expense=d.economicType==='expense';
 const accounts=directory.filter(e=>e.kind==='account'&&e.enabled&&e.confirmed);
 const ownAccounts=accounts.filter(e=>e.owner==='own'&&e.accountKind==='account');
 const from=accounts.find(e=>e.id===d.fromAccountId);
 return <div className="decision-fields">
  {onlyMissing&&d.economicType&&<p className="field-note">{economicLabels[d.economicType]}{d.categoryId&&d.categoryId!=='SALARY'?` · ${categoryLabel(d)}`:''} · {d.priority&&d.priority!=='not_applicable'?priorityLabel(d.priority):''} {d.regularity&&d.regularity!=='not_applicable'?` · ${regularityLabels[d.regularity]}`:''} {d.personal&&d.personal!=='not_applicable'?` · Личные: ${personalLabels[d.personal]}`:''}</p>}
  <div className="fields">
   {show('economicType')&&!(view==='simple'&&expense)&&!(view==='advanced'&&!expense)&&<label>Экономическое назначение<select aria-label="Экономическое назначение" value={d.economicType??''} onChange={e=>{
    const type=e.target.value as Decision['economicType'];
    if(d.economicType&&type!==d.economicType&&!window.confirm('Смена назначения изменит применимость статьи и аналитических признаков. Подтвердить изменение этой части?'))return;
    const next:Decision={...d,economicType:type||null,categoryId:type==='salary'?'SALARY':null};
    delete next.priority;delete next.regularity;delete next.personal;delete next.fundingSource;delete next.categoryRevision;delete next.savingsPurpose;delete next.reservePurpose;
    onChange(next);
   }}><option value="">Нужно уточнить</option>{Object.entries(economicLabels).filter(([k])=>k!=='purchase_refund').map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('categoryId')&&<label>Статья расходов<select aria-label="Статья расходов" value={legacyTravel(d)?'legacy':d.categoryId??''} onChange={e=>patch({categoryId:(e.target.value||null) as Decision['categoryId'],categoryRevision:2})}><option value="">Выберите статью</option>{legacyTravel(d)&&<option value="legacy" disabled>Прежняя общая статья путешествий — уточнить</option>}{Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
   {expense&&show('priority')&&(compact?<ChoiceField label="Приоритетность" value={d.priority} labels={priorityLabels} onChange={value=>patch({priority:value as Decision['priority']})}/>:<label>Приоритетность<select aria-label="Приоритетность" value={d.priority&&Object.hasOwn(priorityLabels,d.priority)?d.priority:''} onChange={e=>patch({priority:e.target.value as Decision['priority']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(priorityLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>)}
   {expense&&show('regularity')&&(compact?<ChoiceField label="Регулярность" value={d.regularity} labels={regularityLabels} onChange={value=>patch({regularity:value as Decision['regularity']})}/>:<label>Регулярность<select aria-label="Регулярность" value={d.regularity??''} onChange={e=>patch({regularity:e.target.value as Decision['regularity']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(regularityLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>)}
   {expense&&show('personal')&&(compact?<ChoiceField label="Личный расход" value={d.personal} labels={personalLabels} onChange={value=>patch({personal:value as Decision['personal']})}/>:<label>Личные расходы<select aria-label="Личные расходы" value={d.personal??''} onChange={e=>patch({personal:e.target.value as Decision['personal']})}><option value="" disabled>Нужно уточнить</option>{Object.entries(personalLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>)}
   {expense&&view!=='simple'&&(!onlyMissing||expanded)&&<details className="wide"><summary>Финансирование (необязательно)</summary><label>Источник средств<select aria-label="Источник средств" value={d.fundingSource?.state==='unknown'?'unknown':d.fundingSource?.id??(d.fundingSource?.state==='known'?'label':'')} onChange={e=>{
    const id=e.target.value,entry=accounts.find(a=>a.id===id);
    patch({fundingSource:!id?undefined:id==='unknown'?{state:'unknown',id:null,label:''}:entry?{state:'known',id:entry.id,label:entry.label}:{state:'known',id:null,label:''}});
   }}><option value="">Не задан</option><option value="unknown">Не определено</option><option value="label">Указать название</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
   {d.fundingSource?.state==='known'&&!d.fundingSource.id&&<label>Название источника<input maxLength={160} value={d.fundingSource.label} onChange={e=>patch({fundingSource:{state:'known',id:null,label:e.target.value}})}/></label>}<p className="field-note">Счет оплаты не определяет первоначальный источник средств.</p></details>}
   {d.economicType==='savings'&&view!=='advanced'&&<label>Назначение накоплений<select aria-label="Назначение накоплений" value={d.savingsPurpose??''} onChange={e=>patch({savingsPurpose:e.target.value as Decision['savingsPurpose']})}><option value="" disabled>Уточнить</option><option value="investment">Инвестиционные</option><option value="pension">Пенсионные</option><option value="insurance">Страховые</option><option value="unknown">Не определено</option></select></label>}
   {d.economicType==='internal_transfer'&&from?.fundScope==='fnb'&&view!=='advanced'&&<label>Назначение перевода из ФНБ<select aria-label="Назначение перевода из ФНБ" value={d.reservePurpose??''} onChange={e=>patch({reservePurpose:e.target.value as Decision['reservePurpose']})}><option value="" disabled>Уточнить</option><option value="personal">Личные нужды</option><option value="living">Проживание</option><option value="repair">Ремонт</option><option value="other">Прочее</option><option value="unknown">Не определено</option></select></label>}
   {view!=='simple'&&(d.economicType||!onlyMissing)&&(direction==='unknown'||!onlyMissing||expanded)&&<label>Направление<select aria-label="Направление" value={d.direction??direction} onChange={e=>patch({direction:e.target.value as Direction})}><option value="unknown">Не определено</option><option value="out">Исходящее</option><option value="in">Входящее</option></select></label>}
   {view!=='advanced'&&d.economicType==='internal_transfer'&&<><label>Со счета<select aria-label="Со счета" value={d.fromAccountId??''} onChange={e=>patch({fromAccountId:e.target.value||null})}><option value="">Выберите</option>{ownAccounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label><label>На счет<select aria-label="На счет" value={d.toAccountId??''} onChange={e=>patch({toAccountId:e.target.value||null})}><option value="">Выберите</option>{ownAccounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label></>}
  </div>
  {view!=='simple'&&(!onlyMissing||expanded)&&<div className="fields optional-fields"><label>Объект (необязательно)<input value={d.object??''} maxLength={160} onChange={e=>patch({object:e.target.value})}/></label><label>Назначение (необязательно)<input value={d.purpose??''} maxLength={160} onChange={e=>patch({purpose:e.target.value})}/></label><label className="wide">Комментарий (необязательно)<textarea rows={2} maxLength={500} value={d.comment??''} onChange={e=>patch({comment:e.target.value})}/></label></div>}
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
  <strong>{a.component==='fee'?'Комиссия':'Основная часть'} · {money(a.amountMinor)}</strong> — {a.classificationStatus==='pending'&&a.economicType==='purchase_refund'?'Ожидает связи с исходной покупкой':a.economicType?economicLabels[a.economicType]:'Ожидает классификации'}
  {a.categoryId&&a.categoryId!=='SALARY'?` · ${categoryLabel(a)}`:''}
  {a.economicType==='expense'?` · ${priorityLabel(a.priority)} · ${regularityLabels[a.regularity as keyof typeof regularityLabels]} · Личные: ${personalLabels[a.personal as keyof typeof personalLabels]}`:''}
 </p>;
}
