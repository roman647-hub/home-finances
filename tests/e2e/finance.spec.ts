import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const sms=(time='12:00')=>`18 декабря 2026\nОплата 125,50р Карта*9012 Тестовый магазин Баланс 8000р ${time}`;

async function ready(page:Page){await page.goto('./');await expect(page.getByRole('button',{name:'Вручную'})).toBeEnabled();await page.evaluate(async()=>{await navigator.serviceWorker.ready;});}
async function saveEditor(page:Page,editor:ReturnType<Page['locator']>){
 await editor.getByRole('button',{name:'Сохранить и применять',exact:true}).click();
 if(await editor.getByRole('button',{name:'Сохранить конфликтующее правило',exact:true}).isVisible())await editor.getByRole('button',{name:'Сохранить конфликтующее правило',exact:true}).click();
 await expect(editor).toHaveCount(0);
}
async function addRule(page:Page,name='Тестовое правило',category='E04'){
 await page.getByRole('button',{name:'Правила',exact:true}).click();await page.getByRole('button',{name:'Создать правило',exact:true}).click();
 const editor=page.locator('.rule-editor');await editor.getByLabel('Получатель',{exact:true}).fill('Тестовый магазин');
 await editor.locator('.rule-advanced > summary').click();await editor.getByLabel('Название правила').fill(name);await editor.getByRole('combobox',{name:'Банковский тип',exact:true}).selectOption('payment');await editor.getByLabel('Экономическое назначение').selectOption('expense');
 await editor.locator('.rule-advanced > summary').click();await editor.getByLabel('Статья расходов').selectOption(category);
 const priority=editor.getByRole('group',{name:'Приоритетность',exact:true});await priority.getByRole('button',{name:/^Приоритетность:/}).click();await priority.getByRole('button',{name:'Не определено',exact:true}).click();
 await editor.getByRole('group',{name:'Регулярность',exact:true}).getByRole('button',{name:'Регулярные',exact:true}).click();await editor.getByRole('group',{name:'Личный расход',exact:true}).getByRole('button',{name:'Нет',exact:true}).click();await expect(editor.getByRole('combobox',{name:'Источник средств',exact:true})).toBeHidden();await saveEditor(page,editor);
}
async function parse(page:Page,text=sms()){
 await page.getByRole('button',{name:'Ввод',exact:true}).click();await page.getByRole('button',{name:'Вставить SMS',exact:true}).click();await page.getByLabel('Вставьте одно или несколько банковских SMS').fill(text);await page.getByRole('button',{name:'Разобрать текст SMS',exact:true}).click();
}
async function shareText(page:Page,text:string){
 const action=new URL('receive-share',page.url()).href,source='http://127.0.0.1:4173/__test-auto-share';
 await page.route(source,r=>r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><title>Synthetic source</title>'}));await page.goto(source);
 await page.evaluate(({action,text})=>{const form=document.createElement('form');form.method='POST';form.enctype='multipart/form-data';form.acceptCharset='UTF-8';form.action=action;const input=document.createElement('textarea');input.name='text';input.value=text;form.append(input);document.body.append(form);form.submit();},{action,text});
}
async function stored(page:Page,store:string){return page.evaluate(async store=>{const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('home-finances-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});const tx=db.transaction(store,'readonly');const values=await new Promise<any[]>((resolve,reject)=>{const r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});db.close();return values;},store);}

test('rules CRUD, offline automatic text save, persistent result, edit and cancellation with tombstone',async({page,context})=>{
 await ready(page);await addRule(page);await page.getByRole('button',{name:'Еще',exact:true}).click();await page.locator('.diagnostics > summary').click();await expect(page.getByText('Сохранены',{exact:true})).toBeVisible({timeout:120000});await context.setOffline(true);
 const ocr:string[]=[];page.on('request',r=>{if(r.url().includes('/ocr/'))ocr.push(r.url());});await shareText(page,sms());
 await expect(page.locator('.save-toast')).toContainText('Операция сохранена');expect(ocr).toEqual([]);
 expect((await stored(page,'bankOperations')).length).toBe(1);const before=(await stored(page,'allocations'))[0];expect(before.categoryId).toBe('E04');expect(before.priority).toBe('unknown');
 await page.reload();await page.getByRole('button',{name:/^Операции/}).click();await expect(page.locator('article.operation')).toContainText('Сохранено автоматически');
 await page.getByRole('button',{name:'Правила',exact:true}).click();await page.locator('.rule-open').click();const edit=page.locator('.rule-editor');await edit.getByLabel('Статья расходов').selectOption('E05');await saveEditor(page,edit);
 expect((await stored(page,'allocations'))[0].categoryId).toBe('E04');
 await page.getByRole('button',{name:/^Операции/}).click();await page.getByRole('button',{name:'Отменить автосохранение',exact:true}).click();await expect(page.getByText('Пока нет операций',{exact:true})).toBeVisible();expect((await stored(page,'tombstones')).some(t=>t.entityType==='bankOperation')).toBe(true);
 await parse(page);await expect(page.locator('article.draft')).toContainText('Похожая операция');expect((await stored(page,'bankOperations')).length).toBe(0);
});

test('a missing date is the only requested bank field; conflicting rules prevent automatic saving',async({page})=>{
 await ready(page);await addRule(page);
 await parse(page,sms().split('\n')[1]);await expect(page.locator('article.draft').getByRole('button',{name:'Сегодня',exact:true})).toBeVisible();
 await expect(page.locator('article.draft').getByLabel('Сумма, ₽',{exact:true})).toHaveCount(0);expect((await stored(page,'bankOperations')).length).toBe(0);
 await page.locator('article.draft').getByRole('button',{name:'Другая',exact:true}).click();await page.locator('article.draft').getByLabel('Дата',{exact:true}).fill('2026-12-18');await page.getByRole('button',{name:'Проверить и применить правила'}).click();await expect(page.locator('.save-toast')).toContainText('Операция сохранена');
 await addRule(page,'Противоречащее тестовое правило','E05');page.on('dialog',d=>d.accept());await parse(page,sms('12:01'));await expect(page.locator('article.draft')).toContainText('Противоречащие правила');expect((await stored(page,'bankOperations')).length).toBe(1);
});

test('two app windows submitting the same SMS never double-save',async({page,context})=>{
 await ready(page);await addRule(page);const second=await context.newPage();await ready(second);
 await page.getByRole('button',{name:'Ввод',exact:true}).click();await Promise.all([page.getByRole('button',{name:'Вставить SMS',exact:true}).click(),second.getByRole('button',{name:'Вставить SMS',exact:true}).click()]);await Promise.all([page.getByLabel('Вставьте одно или несколько банковских SMS').fill(sms()),second.getByLabel('Вставьте одно или несколько банковских SMS').fill(sms())]);
 await Promise.all([page.getByRole('button',{name:'Разобрать текст SMS',exact:true}).click(),second.getByRole('button',{name:'Разобрать текст SMS',exact:true}).click()]);
 await expect.poll(async()=> (await stored(page,'bankOperations')).length).toBe(1);await expect.poll(async()=> (await stored(page,'allocations')).length).toBe(1);
});

test('manual classification creates a local rule; full JSON replacement restores the saved history',async({page})=>{
 await ready(page);await parse(page);const card=page.locator('article.draft');await card.getByLabel('Экономическое назначение').selectOption('expense');await card.getByLabel('Статья расходов').selectOption('E04');await card.getByLabel('Приоритетность').selectOption('mandatory');await card.getByLabel('Регулярность').selectOption('one_off');await card.getByLabel('Личные расходы').selectOption('yes');await expect(card.getByRole('combobox',{name:'Источник средств',exact:true})).toBeHidden();
 await card.getByRole('button',{name:'Расширенный редактор правила'}).click();const editor=card.locator('.rule-editor');await editor.locator('.rule-advanced > summary').click();await editor.getByLabel('Название правила').fill('Из ручного решения');await saveEditor(page,editor);await expect(page.locator('.save-toast')).toContainText('Операция и правило сохранены');
 expect((await stored(page,'rules')).length).toBe(1);expect((await stored(page,'allocations'))[0].personal).toBe('yes');
 await page.getByRole('button',{name:'Еще',exact:true}).click();const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'Сохранить: Вся база',exact:true}).click();const download=await downloading;const buffer=await readFile((await download.path())!);const backup=JSON.parse(buffer.toString());expect(backup.version).toBe(2);expect(backup.schemaRevision).toBe(2);expect(backup.rules.length).toBe(1);expect(backup.allocations[0].regularity).toBe('one_off');expect(buffer.toString()).not.toContain('receipt:');
 await page.getByLabel('Загрузить: Вся база',{exact:true}).setInputFiles({name:'synthetic-v2.json',mimeType:'application/json',buffer});await page.getByRole('button',{name:'Заменить',exact:true}).click();await expect(page.locator('.data-management').getByRole('status')).toContainText('загрузка завершена');expect((await stored(page,'bankOperations')).length).toBe(1);
 const originalId=(await stored(page,'allocations'))[0].id;
 await page.getByRole('button',{name:/^Операции/}).click();await page.getByRole('button',{name:'Изменить',exact:true}).click();await page.getByLabel('Статья расходов',{exact:true}).selectOption('E05');await page.getByRole('button',{name:'Применить и запомнить',exact:true}).click();
 const remembered=page.locator('.rule-editor');await remembered.locator('.rule-advanced > summary').click();await remembered.getByLabel('Название правила').fill('Из списка операций');await saveEditor(page,remembered);
 await expect(page.getByRole('status')).toContainText('Операция и правило сохранены');expect((await stored(page,'allocations'))[0].id).toBe(originalId);expect((await stored(page,'allocations'))[0].categoryId).toBe('E05');expect((await stored(page,'rules')).length).toBe(2);
 await page.getByRole('button',{name:'Еще',exact:true}).click();await page.getByLabel('Загрузить: Вся база',{exact:true}).setInputFiles({name:'older-v2.json',mimeType:'application/json',buffer});await page.getByRole('button',{name:'Заменить',exact:true}).click();await expect(page.locator('.data-management').getByRole('status')).toContainText('загрузка завершена');expect((await stored(page,'allocations'))[0].categoryId).toBe('E04');expect((await stored(page,'rules')).length).toBe(1);
});

test('pre-migration v1 export precedes upgrade; a real old Dexie client cannot overwrite canonical history',async({page,context,baseURL})=>{
 const base=new URL(baseURL!).href;const old=await context.newPage();const seedUrl=new URL('__test_seed',base).href;
 await old.route(seedUrl,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><title>Synthetic old client</title>'}));await old.goto(seedUrl);
 const fixture={id:'synthetic-legacy-id',date:'2026-12-18',time:'09:00',type:'income',amountMinor:12550,currency:'RUB',party:'Тестовый отправитель',account:'*9012',createdAt:'2026-12-18T09:00:00Z',updatedAt:'2026-12-18T09:00:00Z'};
 await old.evaluate(async op=>{await new Promise<void>((resolve,reject)=>{const r=indexedDB.open('home-finances-v1',10);r.onupgradeneeded=()=>{const store=r.result.createObjectStore('operations',{keyPath:'id'});store.createIndex('date','date');store.createIndex('createdAt','createdAt');};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result;const tx=db.transaction('operations','readwrite');tx.objectStore('operations').add(op);tx.oncomplete=()=>{db.close();resolve();};};});},fixture);
 await page.goto('./');await expect(page.getByRole('heading',{name:'Подготовка сохраненных данных'})).toBeVisible();expect(await page.evaluate(async()=>{const r=await new Promise<IDBDatabase>(resolve=>{const q=indexedDB.open('home-finances-v1');q.onsuccess=()=>resolve(q.result);});const version=r.version;r.close();return version;})).toBe(10);
 const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'Скачать копию v1 до переноса'}).click();const copy=JSON.parse((await readFile((await (await downloading).path())!)).toString());expect(copy.version).toBe(1);expect(copy.operations).toEqual([fixture]);
 await old.evaluate(async()=>{(window as any).__held=await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open('home-finances-v1');r.onsuccess=()=>resolve(r.result);});});
 await page.getByLabel('Копия сохранена, можно переносить данные').check();await page.getByRole('button',{name:'Перенести данные',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Закройте другие окна');await old.evaluate(()=>{(window as any).__held.close();});await expect(page.getByRole('button',{name:'Вручную'})).toBeEnabled();await page.getByRole('button',{name:/^Операции/}).click();await expect(page.getByRole('heading',{name:'Тестовый отправитель',exact:true})).toBeVisible();expect((await stored(page,'allocations'))[0].economicType).toBeNull();
 const moduleUrl=new URL('__test_dexie.mjs',base).href;const dexie=await readFile('node_modules/dexie/dist/dexie.mjs','utf8');await old.route(moduleUrl,r=>r.fulfill({contentType:'application/javascript',body:dexie}));
 await old.evaluate(async({url,op})=>{const {default:Dexie}=await import(url);const db=new Dexie('home-finances-v1');db.version(1).stores({operations:'id,date,createdAt'});await db.open();await db.table('operations').put({...op,party:'Правка из старого окна'});db.close();},{url:moduleUrl,op:fixture});
 await expect(page.getByText(/Есть изменения из старого клиента/)).toBeVisible();expect((await stored(page,'bankOperations'))[0].party).toBe('Тестовый отправитель');await page.getByRole('button',{name:'Еще',exact:true}).click();await page.locator('.diagnostics > summary').click();await expect(page.locator('.diagnostics')).toContainText('Несверенные изменения прежнего клиента: 1');
});

test('a versionchange closes the current client and blocks writes until reload',async({page,context,baseURL})=>{
 await ready(page);const second=await context.newPage();const url=new URL('__test_versionchange',baseURL!).href;await second.route(url,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Synthetic upgrade</title>'}));await second.goto(url);
 await second.evaluate(async()=>{await new Promise<void>((resolve,reject)=>{const r=indexedDB.open('home-finances-v1',40);r.onsuccess=()=>{r.result.close();resolve();};r.onerror=()=>reject(r.error);});});
 await expect(page.getByRole('alert')).toContainText('Данные обновлены в другом окне');await expect(page.getByRole('button',{name:'Вручную'})).toBeDisabled();
 await page.reload();await expect(page.getByRole('alert')).toContainText('Нужна более новая версия');
});

test('directory import remains local, previews changes and survives an offline restart',async({page,context})=>{
 await ready(page);await page.getByRole('button',{name:'Еще',exact:true}).click();await page.locator('.diagnostics > summary').click();await expect(page.getByText('Сохранены',{exact:true})).toBeVisible({timeout:120000});await context.setOffline(true);
 const entry={id:'synthetic-local-account',revision:1,createdAt:'2026-12-18T12:00:00Z',updatedAt:'2026-12-18T12:00:00Z',kind:'account',label:'Синтетический резерв',enabled:true,confirmed:true,accountMask:'*3456',accountKind:'account',owner:'own',role:'reserve',linkedAccountId:null,alias:'',canonicalParty:''};
 const buffer=Buffer.from(JSON.stringify({format:'home-finances-directory',version:1,entries:[entry]}));
 await page.getByLabel('Загрузить: Справочники',{exact:true}).setInputFiles({name:'synthetic-directory.json',mimeType:'application/json',buffer});await expect(page.getByRole('heading',{name:'Заменить: Справочники'})).toBeVisible();expect((await stored(page,'localDirectory')).length).toBe(0);
 await page.getByRole('button',{name:'Заменить'}).click();await expect(page.locator('.data-directory')).toContainText('1 запись');expect((await stored(page,'localDirectory'))[0].role).toBe('reserve');
 await page.reload();await page.getByRole('button',{name:'Правила',exact:true}).click();await expect(page.getByRole('heading',{name:'Синтетический резерв',exact:true})).toBeVisible();expect((await stored(page,'localDirectory')).length).toBe(1);
});

test('split amount typing is stable and removing a part retains the surviving allocation ID',async({page})=>{
 await ready(page);await parse(page);const card=page.locator('article.draft');await card.getByRole('button',{name:'Добавить часть',exact:true}).click();
 const first=card.locator('.allocation-editor').nth(0),second=card.locator('.allocation-editor').nth(1);
 await first.getByLabel('Сумма части, ₽').fill('');await first.getByLabel('Сумма части, ₽').pressSequentially('50,00');await expect(first.getByLabel('Сумма части, ₽')).toHaveValue('50,00');await second.getByLabel('Сумма части, ₽').fill('75,50');
 for(const [part,category] of [[first,'E04'],[second,'E06']] as const){await part.getByLabel('Экономическое назначение',{exact:true}).selectOption('expense');await part.getByLabel('Статья расходов',{exact:true}).selectOption(category);await part.getByLabel('Приоритетность',{exact:true}).selectOption('unknown');await part.getByLabel('Регулярность',{exact:true}).selectOption('one_off');await part.getByLabel('Личные расходы',{exact:true}).selectOption('no');}
 await card.getByRole('button',{name:'Сохранить операцию',exact:true}).click();await expect(page.locator('.save-toast')).toContainText('Операция сохранена');const parts=await stored(page,'allocations');expect(parts.length).toBe(2);const kept=parts.find(a=>a.categoryId==='E06');
 await page.getByRole('button',{name:/^Операции/}).click();await page.getByRole('button',{name:'Изменить',exact:true}).click();page.on('dialog',d=>d.accept());await page.locator('.allocation-editor').nth(0).getByRole('button',{name:'Убрать часть',exact:true}).click();await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect(page.locator('main').getByRole('status')).toContainText('Изменения сохранены');
 const after=await stored(page,'allocations');expect(after.length).toBe(1);expect(after[0].id).toBe(kept.id);expect(after[0].amountMinor).toBe(12550);
});
