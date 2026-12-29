import type { ReportRow } from './projection.ts';
import type { PeriodSpec } from './period.ts';
import { periodBounds } from './period.ts';
export const CSV_COLUMNS = ['csv_version','accounting_contract_version','operation_id','allocation_id','event_id','date','time','currency','amount','amount_minor','expense_effect_minor','salary_effect_minor','bank_type','economic_type','category_id','category_name','category_revision','priority','regularity','personal','counterparty','account_kind','account_mask','account_id','funding_source_id','funding_source_label','funding_source_state','source_account_id','destination_account_id','direction','savings_purpose','savings_effect_minor','purpose','object','comment','classification_status','analytics_status','related_operation_ids','related_allocation_ids','is_fee','is_refund','decision_origin','rule_id','rule_version','funding_role','funding_purpose','funding_effect_minor'] as const;
// Profile: preserve original storage; only exported text is escaped and neutralized.
export function csvText(value:string){
 let text=value.replace(/^[\s\u0000-\u0020\u007f]+/u,prefix=>prefix.replace(/\t/g,'\\t').replace(/\r/g,'\\r').replace(/\n/g,'\\n'));
 if(/^[\s\u0000-\u0020\u007f]*[=+\-@＝＋－＠]/u.test(value)||/^[\s\u0000-\u0020\u007f]*(?:https?:|file:|data:|www\.)/iu.test(value))text='\t'+text;
 return '"'+text.replace(/"/g,'""')+'"';
}
function number(n:number){if(!Number.isSafeInteger(n))throw new Error('Некорректное число CSV');return String(n);}
export function rubles(n:number){number(n);const abs=Math.abs(n);return `${n<0?'-':''}${Math.floor(abs/100)},${String(abs%100).padStart(2,'0')}`;}
export function exportCSV(rows:ReportRow[]){
 const lines=[CSV_COLUMNS.join(';')];
 for(const a of rows){const values:Record<typeof CSV_COLUMNS[number],string|number>={
  csv_version:1,accounting_contract_version:2,operation_id:a.operationId,allocation_id:a.id,event_id:a.eventId,date:a.date,time:a.time,currency:a.currency,amount:rubles(a.amountMinor),amount_minor:a.amountMinor,expense_effect_minor:a.expenseEffectMinor,salary_effect_minor:a.salaryEffectMinor,
  bank_type:a.fact.bankType,economic_type:a.economicType??'unknown',category_id:a.categoryId??(a.classificationStatus==='pending'?'':'not_applicable'),category_name:a.categoryName,category_revision:a.categoryRevision??1,priority:a.priority,regularity:a.regularity,personal:a.personal,counterparty:a.fact.party??'',account_kind:a.fact.accountKind,account_mask:a.fact.accountMask,account_id:a.accountId,
  funding_source_id:a.fundingSource.id??'',funding_source_label:a.fundingSource.label,funding_source_state:a.fundingSource.state,source_account_id:a.fromAccountId??'',destination_account_id:a.toAccountId??'',direction:a.direction,savings_purpose:a.economicType==='savings'?a.savingsPurpose??'unknown':'not_applicable',savings_effect_minor:a.savingsEffectMinor,purpose:a.purpose,object:a.object,comment:a.comment,
  classification_status:a.classificationStatus,analytics_status:a.analyticsStatus,related_operation_ids:JSON.stringify(a.relatedOperationIds),related_allocation_ids:JSON.stringify(a.relatedAllocationIds),is_fee:a.component==='fee'?1:0,is_refund:a.economicType==='purchase_refund'?1:0,decision_origin:a.decisionOrigin,rule_id:a.ruleId??'',rule_version:a.ruleVersion??'',funding_role:a.fundingRole,funding_purpose:a.fundingPurpose,funding_effect_minor:a.fundingEffectMinor};
  lines.push(CSV_COLUMNS.map(k=>typeof values[k]==='number'?number(values[k] as number):k==='amount'?values[k]:csvText(values[k] as string)).join(';'));
 }
 return '\uFEFF'+lines.join('\r\n')+'\r\n';
}
export function csvFilename(period:PeriodSpec){const b=periodBounds(period);return `finance_${b?b.from+'_'+b.to:'all'}.csv`;}
export function downloadCSV(rows:ReportRow[],period:PeriodSpec){const url=URL.createObjectURL(new Blob([exportCSV(rows)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=csvFilename(period);a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
