import { useState } from 'react';
import { bankLabels, parseAmount, validDate, type Draft, type BankType } from '../domain';
export function BankFields({draft,onChange,onlyMissing=false}:{draft:Draft;onChange:(patch:Partial<Draft>)=>void;onlyMissing?:boolean}){
 const [expanded,setExpanded]=useState(false);
 const all=!onlyMissing||expanded;
 const type=draft.bankType??(draft.type==='income'?'incoming':draft.type==='withdrawal'?'withdrawal':'payment');
 return <div className="bank-fields">
  {onlyMissing&&<p className="recognized-bank">{bankLabels[type]} · {draft.amount||'сумма не прочитана'} ₽ · {draft.date||'нужна дата'} · {draft.time||'нужно время'} · {draft.party||'контрагент неизвестен'} · {draft.account||'нужна маска'}{draft.feeAmount!==undefined?` · Комиссия ${draft.feeAmount||'?'} ₽`:''}</p>}
  <div className="fields">
  {all&&<label>Тип операции<select aria-label="Тип операции" value={type} onChange={e=>{const bankType=e.target.value as BankType;onChange({bankType,type:bankType==='incoming'?'income':bankType==='withdrawal'?'withdrawal':'expense'});}}>{Object.entries(bankLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
  {(all||parseAmount(draft.amount)===null)&&<label>Сумма, ₽<input inputMode="decimal" value={draft.amount} onChange={e=>onChange({amount:e.target.value})} placeholder="0,00"/></label>}
  {(all||!validDate(draft.date))&&<label>Дата<input type="date" value={draft.date} onChange={e=>onChange({date:e.target.value})}/></label>}
  {(all||!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time))&&<label>Время операции<input type="time" value={draft.time} onChange={e=>onChange({time:e.target.value})}/></label>}
  {(all||(!draft.party&&!['debit','withdrawal','transfer'].includes(type)))&&<label className="wide">Получатель / отправитель<input maxLength={160} value={draft.party} onChange={e=>onChange({party:e.target.value})} placeholder={['debit','withdrawal','transfer'].includes(type)?'Можно оставить неизвестным':'Название или имя'}/></label>}
  {(all||!/^\*\d{4}$/.test(draft.account))&&<label>Карта / счет<input value={draft.account} maxLength={5} onChange={e=>onChange({account:e.target.value})} placeholder="*1234"/></label>}
  {all&&<><label>Вид идентификатора<select aria-label="Вид идентификатора" value={draft.accountKind??''} onChange={e=>onChange({accountKind:(e.target.value||undefined) as Draft['accountKind']})}><option value="">Не определен</option><option value="card">Карта</option><option value="account">Счет</option></select></label>
  <label className="checkbox wide"><input type="checkbox" checked={draft.feeAmount!==undefined} onChange={e=>onChange({feeAmount:e.target.checked?'':undefined})}/>Комиссия указана в уведомлении</label></>}
  {draft.feeAmount!==undefined&&(all||(draft.feeAmount!== '0'&&parseAmount(draft.feeAmount)===null))&&<label>Комиссия, ₽<input inputMode="decimal" value={draft.feeAmount} onChange={e=>onChange({feeAmount:e.target.value})} placeholder="Включая явный ноль"/></label>}
  </div>{onlyMissing&&<button type="button" className="text-button" onClick={()=>setExpanded(!expanded)}>{expanded?'Свернуть банковские поля':'Исправить распознанные банковские поля'}</button>}
 </div>;
}
