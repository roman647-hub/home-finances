import { validDate, type Draft } from './domain.ts';
import type { BankOperation } from './accounting/model.ts';

// Read the device calendar first; UTC is only used for calendar arithmetic.
export function localCalendarDate(offset=0,now=new Date()):string {
 return new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()+offset)).toISOString().slice(0,10);
}
const bankFields=['date','time','type','bankType','amount','party','account','accountKind','feeAmount'] as const;
export const bankFieldsChanged=(draft:Draft,patch:Partial<Draft>)=>bankFields.some(key=>Object.hasOwn(patch,key)&&patch[key]!==draft[key]);
export function patchIntakeDraft(draft:Draft,patch:Partial<Draft>):Draft {
 return {...draft,...patch,...(bankFieldsChanged(draft,patch)?{allowDuplicate:false}:{})};
}
export function fillMissingGroupDate(drafts:Draft[],group:string,date:string):Draft[] {
 if(!validDate(date))return drafts;
 return drafts.map(d=>d.group===group&&!validDate(d.date)?patchIntakeDraft(d,{date}):d);
}
// Equal creation timestamps have no recorded commit order. The ID is a stable
// tie-breaker, not a reconstruction of historical save order.
export function lastSavedOperation(facts:BankOperation[]):BankOperation|undefined {
 return facts.reduce<BankOperation|undefined>((last,fact)=>!last||Date.parse(fact.createdAt)>Date.parse(last.createdAt)||
  Date.parse(fact.createdAt)===Date.parse(last.createdAt)&&fact.id>last.id?fact:last,undefined);
}
