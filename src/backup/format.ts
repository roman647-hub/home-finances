import { validateFunding } from '../reports/funding.ts';
import { validateAccountingLinks, usesLinkAccounting } from '../accounting/links.ts';
import { decodeBackup as decodeV1, MAX_BACKUP_SIZE as MAX_V1 } from '../backup.ts';
import { graphFromLegacy } from '../storage/database.ts';
import { categories, DATA_REVISION, CATALOG_REVISION, validateBank, validateBundle, validMinor, textErrors, type FinanceGraph,
  type BankOperation, type ClassificationRule, type Decision, type FundingSource, type LegacyChange } from '../accounting/model.ts';
import { validateDirectory, validateRule } from '../classification/rules.ts';
import type { Operation } from '../domain.ts';

export const MAX_V2_BACKUP_SIZE=32*1024*1024;
export interface BackupV2 extends FinanceGraph {
  format:'home-finances';version:2;schemaRevision:1|2|3|4;catalogRevision:1|2;appVersion:string;exportedAt:string;
  legacyPending:LegacyChange[];
}
export interface DecodedBackup { snapshot:BackupV2; sourceVersion:1|2 }
function fail(message:string):never { throw new Error(`Копия не принята: ${message}`); }
type Obj=Record<string,unknown>;
function obj(v:unknown,keys:string[],required=keys):Obj{
  if(!v||typeof v!=='object'||Array.isArray(v))return fail('ожидается объект');
  const o=v as Obj;if(Object.keys(o).some(k=>!keys.includes(k))||required.some(k=>!Object.hasOwn(o,k)))return fail('неизвестные или отсутствующие поля');return o;
}
function str(v:unknown,max=160){if(typeof v!=='string'||v.length>max)return fail('некорректная строка');return v;}
function id(v:unknown){const s=str(v,220);if(!s||/[\u0000-\u0020]/u.test(s))return fail('некорректный ID');return s;}
function dateTime(v:unknown){const s=str(v,40);if(!Number.isFinite(Date.parse(s)))return fail('некорректная отметка времени');}
function integer(v:unknown,min=1){if(!Number.isSafeInteger(v)||(v as number)<min)return fail('некорректное целое');}
function bool(v:unknown){if(typeof v!=='boolean')return fail('некорректный логический признак');}
function one(v:unknown,values:readonly unknown[]){if(!values.includes(v))return fail('неизвестное значение классификатора');}
function nullableId(v:unknown){if(v!==null)id(v);}
const bankTypes=['payment','sbp_payment','transfer','incoming','withdrawal','debit'];
const directions=['in','out','unknown'];
const origins=['migration','manual','rule','restore'];
const economicTypes=['expense','salary','internal_transfer','savings','capital_return','purchase_refund'];
const priorities=['mandatory','additional','priority','basic','nonessential','unknown','not_applicable'];
const regularities=['recurring','one_off','unknown','not_applicable'];
const personal=['yes','no','unknown','not_applicable'];
const fundingKeys=['state','id','label'];
const decisionKeys=['economicType','categoryId','priority','regularity','personal','fundingSource','direction','fromAccountId','toAccountId','object','purpose','comment'];
const metadataKeys=['categoryRevision','savingsPurpose','reservePurpose'];
const versioned=['id','revision','createdAt','updatedAt'];
function base(o:Obj){id(o.id);integer(o.revision);dateTime(o.createdAt);dateTime(o.updatedAt);}
function funding(v:unknown){const o=obj(v,fundingKeys);one(o.state,['known','unknown','not_applicable']);nullableId(o.id);str(o.label);}
function decision(v:unknown){const o=obj(v,[...decisionKeys,...metadataKeys],[]);
  if('categoryRevision'in o)one(o.categoryRevision,[1,2]);
  if('savingsPurpose'in o)one(o.savingsPurpose,['investment','pension','insurance','unknown']);
  if('reservePurpose'in o)one(o.reservePurpose,['personal','living','repair','other','unknown']);
  if('economicType'in o)one(o.economicType,[null,...economicTypes]);if('categoryId'in o)one(o.categoryId,[null,'SALARY',...Object.keys(categories)]);
  if('priority'in o)one(o.priority,priorities);if('regularity'in o)one(o.regularity,regularities);if('personal'in o)one(o.personal,personal);
  if('fundingSource'in o)funding(o.fundingSource);if('direction'in o)one(o.direction,directions);
  for(const key of ['fromAccountId','toAccountId'])if(key in o)nullableId(o[key]);
  for(const key of ['object','purpose','comment'])if(key in o)str(o[key],key==='comment'?500:160);
  return o as Decision;
}
function rule(v:unknown){
  const o=obj(v,['id','version','name','enabled','confirmed','conditions','action','createdAt','updatedAt']);
  id(o.id);integer(o.version);str(o.name);bool(o.enabled);bool(o.confirmed);dateTime(o.createdAt);dateTime(o.updatedAt);
  const c=obj(o.conditions,['party','bankType','accountId','accountMask','accountKind','amountMinor','excludeAmountMinor'],[]);
  if('party'in c)str(c.party);if('bankType'in c)one(c.bankType,bankTypes);if('accountId'in c)id(c.accountId);
  if('accountMask'in c)str(c.accountMask,5);if('accountKind'in c)one(c.accountKind,['card','account','unknown']);
  if('amountMinor'in c&&!validMinor(c.amountMinor))fail('сумма условия');
  if('excludeAmountMinor'in c&&!validMinor(c.excludeAmountMinor))fail('исключенная сумма');
  const a=obj(o.action,['principal','fee'],['principal']);if(!Array.isArray(a.principal)||a.principal.length<1||a.principal.length>30)fail('число частей правила');
  for(const p of a.principal as unknown[]){const part=obj(p,['amountMinor','decision']);if(part.amountMinor!==null&&!validMinor(part.amountMinor))fail('сумма части правила');decision(part.decision);}
  if('fee'in a)decision(a.fee);
}
function bank(v:unknown){const o=obj(v,[...versioned,'date','time','bankType','amountMinor','currency','party','accountMask','accountKind','feeMinor','direction','quality','inputSource','autoSaved']);base(o);
  str(o.date,10);str(o.time,5);one(o.bankType,bankTypes);one(o.currency,['RUB']);if(o.party!==null)str(o.party);
  str(o.accountMask,5);one(o.accountKind,['card','account','unknown']);one(o.direction,directions);one(o.quality,['parsed','reviewed','legacy']);
  one(o.inputSource,['legacy','manual','text','ocr','share_text','share_image','backup']);bool(o.autoSaved);
  if(!validMinor(o.amountMinor)||(o.feeMinor!==null&&!validMinor(o.feeMinor,true)))fail('сумма банковского факта');
  const errors=validateBank(o as unknown as BankOperation);if(errors.length)fail(errors.join('. '));
}
function allocation(v:unknown){const required=[...versioned,'eventId','component','amountMinor','currency','classificationStatus',...decisionKeys,'decisionOrigin','ruleId','ruleVersion'];const o=obj(v,[...required,...metadataKeys],required);base(o);id(o.eventId);
  one(o.component,['principal','fee']);if(!validMinor(o.amountMinor))fail('сумма составляющей');one(o.currency,['RUB']);one(o.classificationStatus,['confirmed','pending']);
  decision(Object.fromEntries([...decisionKeys,...metadataKeys.filter(k=>k in o)].map(k=>[k,o[k]])));one(o.decisionOrigin,origins);nullableId(o.ruleId);if(o.ruleVersion!==null)integer(o.ruleVersion);
  if((o.ruleId===null)!==(o.ruleVersion===null))fail('основание правила');
}
function event(v:unknown){const required=[...versioned,'bankOperationId','factRevision','mode','status','decisionOrigin','ruleId','ruleVersion'];const o=obj(v,[...required,'funding'],required);
 if('funding'in o){const f=obj(o.funding,['version','confirmedAt','fromAccountId','toAccountId','fromRevision','toRevision','fromRole','fromScope','toRole','purpose','parts']);one(f.version,[1]);dateTime(f.confirmedAt);id(f.fromAccountId);id(f.toAccountId);integer(f.fromRevision);integer(f.toRevision);one(f.fromRole,['reserve','current','investment','other']);one(f.fromScope,['fnb']);one(f.toRole,['current']);one(f.purpose,['personal','living','repair','other','unknown']);if(!Array.isArray(f.parts)||f.parts.length>30)fail('части финансирования');for(const v of f.parts as unknown[]){const p=obj(v,['allocationId','amountMinor']);id(p.allocationId);if(!validMinor(p.amountMinor))fail('сумма финансирования');}}base(o);id(o.bankOperationId);integer(o.factRevision);
  one(o.mode,['direct','allocated_transfer','terminal_payments','cash_pending']);one(o.status,['confirmed','pending','partial']);one(o.decisionOrigin,origins);nullableId(o.ruleId);if(o.ruleVersion!==null)integer(o.ruleVersion);
  if((o.ruleId===null)!==(o.ruleVersion===null))fail('основание события');
}
function directory(v:unknown){const required=[...versioned,'kind','label','enabled','confirmed','accountMask','accountKind','owner','role','linkedAccountId','alias','canonicalParty'];const o=obj(v,[...required,'fundScope'],required);base(o);
  if('fundScope'in o)one(o.fundScope,['fnb','cushion','other','unknown']);
  one(o.kind,['account','party_alias']);str(o.label);bool(o.enabled);bool(o.confirmed);if(o.accountMask!==null)str(o.accountMask,5);
  one(o.accountKind,['card','account','unknown']);one(o.owner,['own','external','unknown']);one(o.role,['reserve','current','investment','other','unknown']);nullableId(o.linkedAccountId);str(o.alias);str(o.canonicalParty);
}
function link(v:unknown){const o=obj(v,[...versioned,'kind','fromOperationId','toOperationId','allocationId','amountMinor','fromFactRevision','toFactRevision','confirmed']);base(o);
  one(o.kind,['transfer','terminal_payment','refund']);id(o.fromOperationId);id(o.toOperationId);nullableId(o.allocationId);if(!validMinor(o.amountMinor))fail('сумма связи');integer(o.fromFactRevision);integer(o.toFactRevision);bool(o.confirmed);
}
function tombstone(v:unknown){const o=obj(v,['id','entityType','entityId','revision','deletedAt','factMatch']);id(o.id);id(o.entityId);integer(o.revision);dateTime(o.deletedAt);
  one(o.entityType,['bankOperation','event','allocation','link','rule','directory']);
  if(o.id!==`${o.entityType}:${o.entityId}`)fail('ID маркера удаления');
  if(o.factMatch!==null){const f=obj(o.factMatch,['date','time','bankType','amountMinor','currency','party','accountMask','accountKind','feeMinor']);
    bank({...f,id:'marker',revision:1,createdAt:o.deletedAt,updatedAt:o.deletedAt,direction:f.bankType==='incoming'?'in':f.bankType==='transfer'?'unknown':'out',quality:'reviewed',inputSource:'backup',autoSaved:false});
  }
}
function legacyOperation(v:unknown):Operation{
  const body=JSON.stringify({format:'home-finances',version:1,operations:[v]});return decodeV1(body)[0];
}
function legacyChange(v:unknown){const o=obj(v,['id','kind','before','after']);id(o.id);one(o.kind,['added','changed','deleted']);
  for(const key of ['before','after'])if(o[key]!==null){const validated=legacyOperation(o[key]);if(validated.id!==o.id)fail('ID старой записи');o[key]=validated;}
  if((o.kind==='added'&&(o.before!==null||o.after===null))||(o.kind==='deleted'&&(o.before===null||o.after!==null))||(o.kind==='changed'&&(o.before===null||o.after===null)))fail('состояние старой записи');
}
export function validateGraph(graph:FinanceGraph){
  const maps={facts:new Map(graph.bankOperations.map(f=>[f.id,f])),events:new Map(graph.accountingEvents.map(e=>[e.id,e])),parts:new Map(graph.allocations.map(a=>[a.id,a])),directory:new Map(graph.localDirectory.map(e=>[e.id,e]))};
  const partsByEvent=new Map<string,typeof graph.allocations>();
  for(const a of graph.allocations)partsByEvent.set(a.eventId,[...partsByEvent.get(a.eventId)??[],a]);
  const eventsByFact=new Map<string,number>();
  for(const e of graph.accountingEvents){const fact=maps.facts.get(e.bankOperationId);if(!fact)fail('событие без банковского факта');eventsByFact.set(fact.id,(eventsByFact.get(fact.id)??0)+1);
    const errors=validateBundle(fact,e,partsByEvent.get(e.id)??[]);if(errors.length)fail(errors.join('. '));}
  for(const f of graph.bankOperations)if(eventsByFact.get(f.id)!==1)fail('у факта должно быть ровно одно событие');
  for(const a of graph.allocations){if(!maps.events.has(a.eventId))fail('часть без события');for(const account of [a.fromAccountId,a.toAccountId,a.fundingSource.id])if(account&&maps.directory.get(account)?.kind!=='account')fail('неизвестный локальный счет');}
  for(const e of graph.localDirectory){const errors=validateDirectory(e,graph.localDirectory);if(errors.length)fail(errors.join('. '));}
  for(const r of graph.rules){const errors=validateRule(r,graph.localDirectory);if(errors.length)fail(errors.join('. '));}
  const edges=new Map<string,string[]>();
  const covered=new Map<string,number>();
  for(const l of graph.accountingLinks){const from=maps.facts.get(l.fromOperationId),to=maps.facts.get(l.toOperationId);
    if(!from||!to||from.id===to.id||from.revision!==l.fromFactRevision||to.revision!==l.toFactRevision)fail('поврежденная или устаревшая связь');
    if(l.amountMinor>(l.allocationId?maps.parts.get(l.allocationId)?.amountMinor??0:Math.min(from.amountMinor,to.amountMinor)))fail('связь превышает сумму источника');
    if(l.allocationId&&!maps.parts.has(l.allocationId))fail('связь без составляющей');
    if(l.kind!=='transfer'&&!l.allocationId)fail('для платежа/возврата нужна составляющая');
    if(l.kind==='refund'&&l.allocationId){const a=maps.parts.get(l.allocationId)!;if(a.economicType!=='expense'||a.classificationStatus!=='confirmed')fail('возврат без подтвержденного расхода');}
    const key=`${l.kind}:${l.allocationId??l.fromOperationId}`;covered.set(key,(covered.get(key)??0)+l.amountMinor);
    const capacity=l.allocationId?maps.parts.get(l.allocationId)!.amountMinor:from.amountMinor;if(covered.get(key)!>capacity)fail('превышено покрытие части');
    edges.set(from.id,[...edges.get(from.id)??[],to.id]);
  }
  const indegrees=new Map([...maps.facts.keys()].map(id=>[id,0]));
  for(const targets of edges.values())for(const id of targets)indegrees.set(id,(indegrees.get(id)??0)+1);
  const queue=[...indegrees].filter(([,n])=>n===0).map(([id])=>id);let visited=0;
  for(let head=0;head<queue.length;head++){const id=queue[head];visited++;for(const to of edges.get(id)??[]){const n=indegrees.get(to)!-1;indegrees.set(to,n);if(n===0)queue.push(to);}}
  if(visited!==maps.facts.size)fail('цикл связей');
  validateAccountingLinks(graph);
  validateFunding(graph);
  const activeByType:Record<string,Set<string>>={bankOperation:new Set(maps.facts.keys()),event:new Set(maps.events.keys()),allocation:new Set(maps.parts.keys()),link:new Set(graph.accountingLinks.map(l=>l.id)),rule:new Set(graph.rules.map(r=>r.id)),directory:new Set(maps.directory.keys())};
  for(const t of graph.tombstones)if(activeByType[t.entityType]?.has(t.entityId))fail('активная запись одновременно помечена удаленной');
}
export function decodeFinanceBackup(text:string):DecodedBackup{
  const size=new TextEncoder().encode(text).length;if(size>MAX_V2_BACKUP_SIZE)fail('файл больше 32 МБ');
  let value:unknown;try{value=JSON.parse(text);}catch{fail('некорректный JSON');}
  if((value as Obj)?.version===1){if(size>MAX_V1)fail('копия v1 больше 8 МБ');const graph=graphFromLegacy(decodeV1(text));return {sourceVersion:1,snapshot:{...graph,format:'home-finances',version:2,schemaRevision:1,catalogRevision:1,appVersion:'v1-adapter',exportedAt:new Date().toISOString(),legacyPending:[]}};}
  const keys=['format','version','schemaRevision','catalogRevision','appVersion','exportedAt','bankOperations','accountingEvents','allocations','accountingLinks','localDirectory','rules','tombstones','legacyPending'];
  const o=obj(value,keys);if(o.format!=='home-finances'||o.version!==2||!((o.schemaRevision===1&&o.catalogRevision===1)||([2,3,4].includes(o.schemaRevision as number)&&o.catalogRevision===2)))fail('неизвестная версия или ревизия');str(o.appVersion,60);dateTime(o.exportedAt);
  const sections:[string,number,(v:unknown)=>void][]=[['bankOperations',20000,bank],['accountingEvents',20000,event],['allocations',100000,allocation],['accountingLinks',40000,link],['localDirectory',10000,directory],['rules',10000,rule],['tombstones',100000,tombstone],['legacyPending',20000,legacyChange]];
  for(const [key,limit,check] of sections){if(!Array.isArray(o[key])||(o[key] as unknown[]).length>limit)fail(`лимит раздела ${key}`);const ids=new Set<string>();for(const item of o[key] as unknown[]){check(item);const itemId=(item as Obj).id as string;if(ids.has(itemId))fail(`повтор ID в ${key}`);ids.add(itemId);}}
  const snapshot=o as unknown as BackupV2;
  if(o.schemaRevision!==4&&snapshot.accountingEvents.some(e=>e.funding))fail('снимок финансирования требует ревизии 4');
  if(o.schemaRevision===1){
    const decisions=[...snapshot.allocations,...snapshot.rules.flatMap(r=>[...r.action.principal.map(p=>p.decision),...(r.action.fee?[r.action.fee]:[])])];
    if(decisions.some(d=>metadataKeys.some(k=>k in d)||['mandatory','additional'].includes(d.priority??'')||['E12','E13','E14'].includes(d.categoryId??''))||snapshot.localDirectory.some(e=>'fundScope'in e)||snapshot.rules.some(r=>'excludeAmountMinor'in r.conditions))fail('новые поля требуют ревизии 2');
  }
  validateGraph(snapshot);return {sourceVersion:2,snapshot};
}
export function encodeFinanceBackup(graph:FinanceGraph,legacyPending:LegacyChange[],appVersion:string):string{
  const snapshot:BackupV2={...graph,format:'home-finances',version:2,schemaRevision:graph.accountingEvents.some(e=>e.funding)?4:usesLinkAccounting(graph)?3:DATA_REVISION,catalogRevision:CATALOG_REVISION,appVersion,exportedAt:new Date().toISOString(),legacyPending};
  const text=JSON.stringify(snapshot,null,2);decodeFinanceBackup(text);return text;
}
