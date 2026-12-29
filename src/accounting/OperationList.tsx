import { LinkPanel, LinkConfirmation } from './LinkPanel';
import { effectiveParts } from './links';
import { commitLinkChange, prepareLinkChange, type LinkPlan } from '../storage/link-service';
import { useState } from 'react';
import { bankLabels, money, parseAmount, type Draft } from '../domain';
import { actionFromAllocations } from '../classification/rules';
import { newRule, RuleEditor } from '../classification/RulesPanel';
import type { ClassificationRule } from './model';
import { ActionFields, AllocationSummary } from '../classification/DecisionFields';
import { bankFromDraft, draftFromBank, analyticsStatus, type BankOperation, type RuleAction, type FinanceGraph } from './model';
import { BankFields } from './BankFields';
import { editFinancialOperation, deleteFinancialOperation } from '../storage/finance-service';

export function OperationList({graph,onChanged,onAdd,initialEditId,initialFilter='all'}:{graph:FinanceGraph;onChanged:()=>Promise<void>;onAdd:()=>void;initialEditId?:string|null;initialFilter?:string}){
 const [filter,setFilter]=useState(initialFilter),[editing,setEditing]=useState<{fact:BankOperation;draft:Draft;action?:RuleAction}|null>(()=>{const fact=graph.bankOperations.find(f=>f.id===initialEditId);const event=graph.accountingEvents.find(e=>e.bankOperationId===fact?.id);return fact?{fact,draft:draftFromBank(fact),action:actionFromAllocations(graph.allocations.filter(a=>a.eventId===event?.id))}:null;}),[deleting,setDeleting]=useState<{id:string;revision:number}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[allowUnknown,setAllowUnknown]=useState(false);
 const [linking,setLinking]=useState<string|null>(null),[linkPlan,setLinkPlan]=useState<LinkPlan|null>(null);
 const accounted=effectiveParts(graph);
 const linked=(id:string)=>graph.accountingLinks.some(l=>l.fromOperationId===id||l.toOperationId===id)||graph.accountingEvents.some(e=>e.bankOperationId===id&&(e.mode!=='direct'||!!e.funding));
 const save=async(fact:BankOperation,revision:number,action:RuleAction|undefined,options:{allowUnknown:boolean;allowDuplicate?:boolean})=>{if(linked(fact.id)){setLinkPlan(await prepareLinkChange({kind:'edit',operation:fact,revision,action,...options}));return false;}await editFinancialOperation(fact,revision,action,options);setEditing(null);return true;};
 const [proposal,setProposal]=useState<{rule:ClassificationRule;fact:BankOperation}|null>(null);
 const partsFor=(id:string)=>{const event=graph.accountingEvents.find(e=>e.bankOperationId===id);return graph.allocations.filter(a=>a.eventId===event?.id);};
 const operations=graph.bankOperations.filter(f=>{const parts=accounted.filter(a=>a.operationId===f.id);return filter==='all'||(filter==='pending'?parts.some(a=>a.classificationStatus==='pending'):filter==='analytics'?parts.some(a=>a.classificationStatus==='confirmed'&&analyticsStatus(a)==='incomplete'):filter==='auto'?f.autoSaved:false);}).sort((a,b)=>`${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
 const run=async(fn:()=>Promise<unknown>,message:string)=>{setBusy(true);setError('');setNotice('');try{const completed=await fn();await onChanged();if(completed!==false)setNotice(message);}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 return <section><div className="section-heading"><h2>Сохраненные записи</h2><span className="step">{operations.length} ШТ.</span></div>
  <label className="operation-filter">Показать<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">Все операции</option><option value="pending">Ожидают классификации</option><option value="analytics">Неполная аналитика расходов</option><option value="auto">Сохранены автоматически</option></select></label>
  {error&&<p role="alert" className="warning">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {!operations.length&&<div className="panel empty"><h3>{graph.bankOperations.length?'Нет операций по фильтру':'Пока нет операций'}</h3><button className="secondary" onClick={onAdd}>Добавить операции</button></div>}
  <div className="operation-list">{operations.map(op=><article className="panel operation" key={op.id}>
   {editing?.fact.id===op.id?<><h3>Редактирование операции</h3><fieldset disabled={busy} className="plain-fieldset">
    <BankFields draft={editing.draft} onChange={patch=>{setEditing({...editing,draft:{...editing.draft,...patch},action:undefined});setAllowUnknown(false);}}/>
    {!editing.action&&<p className="warning">Банковские поля изменены. Укажите решение заново или явно оставьте классификацию в ожидании.</p>}
    <ActionFields action={editing.action??{principal:[{amountMinor:null,decision:{}}]}} onChange={action=>setEditing({...editing,action})} directory={graph.localDirectory} direction={op.direction} feeMinor={editing.draft.feeAmount===undefined?null:parseAmount(editing.draft.feeAmount)} allowSplit/>
    <label className="checkbox"><input type="checkbox" checked={allowUnknown} onChange={e=>setAllowUnknown(e.target.checked)}/>Сохранить с неопределенными признаками / в ожидании классификации</label>
    <label className="checkbox"><input type="checkbox" checked={editing.draft.allowDuplicate} onChange={e=>setEditing({...editing,draft:{...editing.draft,allowDuplicate:e.target.checked}})}/>Разрешить совпадение с другой операцией</label>
    <div className="actions"><button className="primary" onClick={()=>void run(async()=>{const fact=bankFromDraft(editing.draft,editing.fact.inputSource,editing.fact);return save(fact,editing.fact.revision,editing.action,{allowUnknown,allowDuplicate:editing.draft.allowDuplicate});},'Изменения сохранены.')}>Сохранить</button><button className="secondary" onClick={()=>{try{const fact=bankFromDraft(editing.draft,editing.fact.inputSource,editing.fact);setProposal({rule:newRule({...(fact.party?{party:fact.party}:{}),bankType:fact.bankType},editing.action??{principal:[{amountMinor:null,decision:{}}]}),fact});}catch(e){setError((e as Error).message);}}}>Применить и запомнить</button><button className="secondary" onClick={()=>{setEditing(null);setProposal(null);}}>Отмена</button></div>
    {proposal&&<RuleEditor key={proposal.rule.id} value={proposal.rule} graph={graph} example={proposal.fact} onCancel={()=>setProposal(null)} onSaved={rule=>{setProposal(null);void run(async()=>{try{const fact=bankFromDraft(editing.draft,editing.fact.inputSource,editing.fact);return await save(fact,editing.fact.revision,rule.action,{allowUnknown,allowDuplicate:editing.draft.allowDuplicate});}catch(e){throw new Error(`Правило сохранено, но правка операции не выполнена: ${(e as Error).message}`);}},'Операция и правило сохранены. Другие операции не изменены.');}}/>}
   </fieldset></>:<>
    <div className="operation-top"><span className={`operation-symbol ${op.direction==='in'?'income':'expense'}`} aria-hidden="true">{op.direction==='in'?'↙':op.direction==='out'?'↗':'↔'}</span><div className="operation-party"><h3>{op.party??'Контрагент не указан'}</h3><span>{op.date.split('-').reverse().join('.')} · {op.time}</span></div><strong className={`amount ${op.direction==='in'?'income':'expense'}`}>{op.direction==='in'?'+':op.direction==='out'?'−':''}{money(op.amountMinor)}</strong></div>
    <p className="field-note">{bankLabels[op.bankType]} · {op.accountMask}{op.feeMinor!==null?` · Комиссия ${money(op.feeMinor)}`:''}</p>
    {op.autoSaved&&<p className="auto-result">Сохранено автоматически</p>}
    {accounted.filter(a=>a.operationId===op.id).map(a=><AllocationSummary key={a.id} part={a}/>)}
    <div className="actions"><button className="text-button" disabled={busy} onClick={()=>setLinking(linking===op.id?null:op.id)}>Связи и учет</button><button className="text-button" disabled={busy} onClick={()=>{setEditing({fact:op,draft:draftFromBank(op),action:actionFromAllocations(partsFor(op.id))});setAllowUnknown(false);setDeleting(null);}}>Изменить</button>{op.autoSaved&&<button className="text-button" disabled={busy} onClick={()=>void run(()=>deleteFinancialOperation(op.id,op.revision,true),'Автосохранение отменено.')}>Отменить автосохранение</button>}<button className="text-button danger" disabled={busy} onClick={()=>{if(linked(op.id))void run(async()=>{setLinkPlan(await prepareLinkChange({kind:'delete',operationId:op.id,revision:op.revision}));return false;},'');else setDeleting({id:op.id,revision:op.revision});}}>Удалить</button></div>
    {linking===op.id&&<LinkPanel op={op} graph={graph} onChanged={onChanged} onClose={()=>setLinking(null)}/>}
    {deleting?.id===op.id&&<div className="delete-confirm"><p>Удалить эту операцию и ее классификацию? Маркер удаления защитит от восстановления старой копией.</p><button className="danger-button" disabled={busy} onClick={()=>void run(async()=>{if(linked(deleting.id)){setLinkPlan(await prepareLinkChange({kind:'delete',operationId:deleting.id,revision:deleting.revision}));setDeleting(null);return false;}await deleteFinancialOperation(deleting.id,deleting.revision);setDeleting(null);},'Операция удалена.')}>Да, удалить</button><button className="secondary" onClick={()=>setDeleting(null)}>Отмена</button></div>}
   </>}
  </article>)}</div>
  {linkPlan&&<LinkConfirmation plan={linkPlan} busy={busy} onCancel={()=>setLinkPlan(null)} onConfirm={()=>void run(async()=>{const confirmed=linkPlan;setLinkPlan(null);await commitLinkChange(confirmed);setEditing(null);setLinking(null);},'Изменение группы сохранено. Независимые факты сохранены.')}/>}
 </section>;
}
