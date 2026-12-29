import { validDate } from '../domain.ts';
export type PeriodSpec = {kind:'day'|'month'|'year';value:string}|{kind:'range';from:string;to:string}|{kind:'all'};
export interface Bounds {from:string;to:string}
export const leap=(y:number)=>y%4===0&&(y%100!==0||y%400===0);
export const monthDays=(y:number,m:number)=>[31,leap(y)?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
const pad=(n:number)=>String(n).padStart(2,'0');
export const calendar=(y:number,m:number,d:number)=>`${String(y).padStart(4,'0')}-${pad(m)}-${pad(d)}`;
export function localToday(){const d=new Date();return calendar(d.getFullYear(),d.getMonth()+1,d.getDate());}
export function periodBounds(p:PeriodSpec):Bounds|null{
 if(p.kind==='all')return null;
 let from:string,to:string;
 if(p.kind==='range'){from=p.from;to=p.to;}
 else if(p.kind==='day'){from=p.value;to=p.value;}
 else if(p.kind==='month'){
  if(!/^\d{4}-\d{2}$/.test(p.value))throw new Error('Укажите месяц');
  const [y,m]=p.value.split('-').map(Number);from=`${p.value}-01`;to=calendar(y,m,monthDays(y,m));
 }else{if(!/^\d{4}$/.test(p.value))throw new Error('Укажите год');from=`${p.value}-01-01`;to=`${p.value}-12-31`;}
 if(!validDate(from)||!validDate(to)||from>to)throw new Error('Укажите корректные границы периода');
 return {from,to};
}
export function nextDay(date:string,step=1){let [y,m,d]=date.split('-').map(Number);d+=step;if(d>monthDays(y,m)){d=1;m++;if(m>12){m=1;y++;}}if(d<1){m--;if(m<1){m=12;y--;}d=monthDays(y,m);}return calendar(y,m,d);}
export function shiftPeriod(p:PeriodSpec,step:number):PeriodSpec{
 if(p.kind==='all'||p.kind==='range')return p;
 periodBounds(p);const [year,month]=p.value.split('-').map(Number);
 if(p.kind==='day')return {kind:'day',value:nextDay(p.value,step)};
 if(p.kind==='year')return {kind:'year',value:String(year+step).padStart(4,'0')};
 let m=month+step,y=year;if(m>12){m=1;y++;}if(m<1){m=12;y--;}return {kind:'month',value:`${y}-${pad(m)}`};
}
export function intervals(bounds:Bounds|null){
 if(!bounds)return {scale:'day' as const,items:[] as {key:string;from:string;to:string}[]};
 const {from,to}=bounds;let at=from,days=0;while(at<=to&&days<=62){days++;at=nextDay(at);}
 const months=(Number(to.slice(0,4))-Number(from.slice(0,4)))*12+Number(to.slice(5,7))-Number(from.slice(5,7))+1;
 const scale=days<=62?'day':months<=36?'month':'year';
 const items:{key:string;from:string;to:string}[]=[];at=from;
 while(at<=to){const [y,m]=at.split('-').map(Number);const end=scale==='day'?at:scale==='month'?calendar(y,m,monthDays(y,m)):`${y}-12-31`;const last=end<to?end:to;items.push({key:at.slice(0,scale==='day'?10:scale==='month'?7:4),from:at,to:last});if(last===to)break;at=nextDay(last);}
 return {scale,items};
}
