import { useEffect, useState } from 'react';
import { bankLabels, money, type Draft } from '../domain';
import { bankFromDraft, type RuleAction, type FinanceGraph, type BankOperation, type ClassificationRule } from '../accounting/model';
import { possibleDuplicate } from '../accounting/model';
import { selectRule, applyAction, stableJSON, actionForRule } from './rules';
import { BankFields } from '../accounting/BankFields';
import { ActionFields } from './DecisionFields';
import { newRule, RuleEditor } from './RulesPanel';
import type { SaveResult } from '../storage/finance-service';

export function draftFact(draft:Draft):BankOperation { const op=bankFromDraft(draft,draft.inputSource??'manual');op.id=draft.id;op.quality=draft.inputSource==='manual'?'reviewed':'parsed';return op; }
export function ReviewCard({draft,index,graph,action,onAction,allowUnknown,onAllowUnknown,onPatch,onSave,onDefer,onRulesSaved,result,reviewed,onReviewed}:{
 draft:Draft;index:number;graph:FinanceGraph;action?:RuleAction;onAction:(a:RuleAction)=>void;allowUnknown:boolean;onAllowUnknown:(v:boolean)=>void;
 onPatch:(p:Partial<Draft>)=>void;onSave:(rule?:ClassificationRule)=>void;onDefer:()=>void;onRulesSaved:(action:RuleAction)=>void;result?:SaveResult;reviewed:boolean;onReviewed:(v:boolean)=>void;
}){
 const [ruleEditor,setRuleEditor]=useState(false),[remember,setRemember]=useState(false);
 let fact:BankOperation|null=null,problem='';try{fact=draftFact(draft);}catch(e){problem=(e as Error).message;}
 const resolution=fact?selectRule(fact,graph.rules,graph.localDirectory):null;
 const effective=action??resolution?.rule?.action??{principal:[{amountMinor:null,decision:{}}]};
 const bundle=fact?applyAction(fact,effective,resolution?.rule??undefined,false,graph.localDirectory):null;
 const duplicate=fact?graph.bankOperations.some(f=>f.id!==fact!.id&&possibleDuplicate(f,fact!)):false;
 const simple=!!fact?.party&&['payment','sbp_payment','debit'].includes(fact.bankType)&&!fact.feeMinor&&!effective.fee&&effective.principal.length===1&&effective.principal[0].amountMinor===null&&effective.principal[0].decision.economicType==='expense';
 const canRemember=simple&&(!resolution?.rule||stableJSON(actionForRule(effective))!==stableJSON(actionForRule(resolution.rule.action)));
 useEffect(()=>{setRemember(false);},[draft.date,draft.time,draft.amount,draft.party,draft.account,draft.bankType,canRemember]);
 const ownershipRisk=!!result?.accountingRiskIds?.length;
 const showDuplicate=duplicate||result?.status==='duplicate';
 const saved=result&&['saved','replayed'].includes(result.status);
 if(saved)return null;
 return <article className={`panel draft ${draft.selected?'':'unselected'}`}>
  <div className="draft-heading review-bank-heading"><label className="checkbox"><input type="checkbox" aria-label={`Операция ${index+1}`} checked={draft.selected} onChange={e=>onPatch({selected:e.target.checked})}/><strong>{draft.party||'Контрагент не указан'}</strong></label><strong className="review-bank-amount">{draft.amount?`${draft.amount} ₽`:'Нужна сумма'}</strong></div>
  <p className="review-bank-meta">{bankLabels[fact?.bankType??draft.bankType??'payment']} · {draft.account||'Нужна маска'} · {draft.time||'Нужно время'}{draft.date?` · ${draft.date.split('-').reverse().join('.')}`:''}{draft.feeAmount!==undefined?` · Комиссия ${draft.feeAmount||'?'} ₽`:''}</p>
   {draft.warnings.map(w=><p className="warning" key={w}>{w}</p>)}
   <BankFields compact draft={draft} onChange={onPatch} onlyMissing={draft.inputSource!=='manual'}/>
   {problem&&<p className="field-note">{problem}</p>}
   {draft.warnings.length>0&&<label className="checkbox"><input type="checkbox" checked={reviewed} onChange={e=>onReviewed(e.target.checked)}/>Я проверил неоднозначные банковские поля</label>}
   {resolution?.conflict&&<p className="warning">Противоречащие правила: выберите решение вручную. Порядок правил не определяет результат.</p>}
   {resolution?.rule&&<p className="field-note">Правило: {resolution.rule.name} · версия {resolution.rule.version}</p>}
   {fact&&<ActionFields action={effective} directory={graph.localDirectory} direction={fact.direction} onlyMissing allowSplit feeMinor={fact.feeMinor} onChange={onAction}/>}
   {bundle&&[...bundle.missing,...bundle.errors].length>0&&<p className="field-note">Нужно уточнить: {[...new Set([...bundle.missing,...bundle.errors])].join(' · ')}</p>}
   {(duplicate||result?.status==='duplicate')&&<p className="warning">{result?.exactDuplicate?'Операция уже существует':'Похожая операция уже сохранена или была удалена. Автоматически повтор не добавляется.'}</p>}
   {result?.status==='duplicate'&&result.reasons.length>0&&<p className="warning">{result.reasons.join(' · ')}</p>}
   {result?.status==='review'&&<p className={result.accountingRiskIds?.length?'warning':'field-note'}>{result.reasons.join(' · ')}</p>}
   {!!result?.accountingRiskIds?.length&&<p className="field-note">Распределения для проверки: {result.accountingRiskIds.map(id=>{const f=graph.bankOperations.find(f=>f.id===id);return f?`${f.date} · ${f.party??'Без контрагента'} · ${money(f.amountMinor)}`:id;}).join('; ')}</p>}
   {result?.status==='cancelled'&&<p className="warning">Прием отменен. Для новой осознанной попытки разберите сообщение заново.</p>}
   {(showDuplicate||ownershipRisk)&&<label className="checkbox duplicate-option"><input type="checkbox" checked={draft.allowDuplicate} onChange={e=>onPatch({allowDuplicate:e.target.checked})}/>{result?.accountingRiskIds?.length?'Подтверждаю: операция не связана с указанными распределениями':'Это отдельная операция, разрешить совпадение'}</label>}
   {!!bundle?.missing.length&&<label className="checkbox"><input type="checkbox" checked={allowUnknown} onChange={e=>onAllowUnknown(e.target.checked)}/>Разрешаю сохранить с неопределенными признаками</label>}
   {canRemember&&<label className="checkbox"><input type="checkbox" checked={remember&&canRemember} onChange={e=>setRemember(e.target.checked)}/>Запомнить правило</label>}
   {remember&&canRemember&&<p className="field-note">{simple?`Условие: получатель «${fact!.party}», тип «${bankLabels[fact!.bankType]}». Без ограничения суммы и карты.`:'Для составных частей, комиссий и других назначений нужен расширенный редактор. Снимите флажок, чтобы сохранить только операцию.'}</p>}
   <div className="actions"><button className="primary" disabled={!fact} onClick={()=>onSave(remember&&canRemember&&fact?{...newRule({party:fact.party!,bankType:fact.bankType},structuredClone(effective)),confirmed:true}:undefined)}>{remember&&canRemember?'Сохранить операцию и правило':'Сохранить операцию'}</button><button className="secondary" disabled={!fact} onClick={onDefer}>Отложить классификацию</button><button className="text-button" disabled={!fact} onClick={()=>setRuleEditor(true)}>Расширенный редактор правила</button></div>
   {ruleEditor&&fact&&<RuleEditor value={resolution?.rule?{...structuredClone(resolution.rule),action:structuredClone(effective)}:newRule({...(fact.party?{party:fact.party}:{}),bankType:fact.bankType},structuredClone(effective))} example={fact} graph={graph} onSaved={rule=>{setRuleEditor(false);onAction(rule.action);onRulesSaved(rule.action);}} onCancel={()=>setRuleEditor(false)}/>}
 </article>;
}
