import { test, expect, type Page } from '@playwright/test';

const sample = 'Оплата 125,50р Карта*9012 Тестовый магазин Баланс 8000р 09:11';
async function ready(page: Page) {
  await page.goto('./');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}
async function share(page: Page, text: string, action = new URL('receive-share', page.url()).href) {
  await externalSource(page);
  await page.evaluate(({ value, action }) => {
    const form = document.createElement('form');
    form.method = 'POST'; form.enctype = 'multipart/form-data';
    form.acceptCharset = 'UTF-8';
    form.action = action;
    const field = document.createElement('input'); field.name = 'text'; field.value = value;
    form.append(field); document.body.append(form); form.submit();
  }, { value: text, action });
}

async function externalSource(page: Page) {
  // The actual source is Android, outside the app's CSP/scope. Keep the app's
  // form-action 'none' intact; emulate the external POST navigation instead.
  const source = 'http://127.0.0.1:4173/__test-share-source';
  await page.route(source, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="UTF-8"><title>Synthetic share source</title>' }));
  await page.goto(source);
}

test('pasted text is parsed offline without any OCR resources or database writes', async ({ page, context }) => {
  await ready(page);
  const ocr: string[] = [];
  page.on('request', request => { if (/\/ocr\//.test(request.url())) ocr.push(request.url()); });
  await context.setOffline(true);
  await page.getByRole('button',{name:'Вставить SMS',exact:true}).click();
  await page.getByLabel('Вставьте одно или несколько банковских SMS').fill(sample);
  await page.getByRole('button', { name: 'Разобрать текст SMS', exact: true }).click();
  await expect(page.locator('article.draft')).toHaveCount(1);
  await expect(page.locator('article.draft .review-bank-heading')).toContainText('125,50');
  await expect(page.locator('#sms-text')).toHaveValue('');
  expect(ocr).toEqual([]);
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.getByText('Пока нет операций', { exact: true })).toBeVisible();
});

test('POST share navigation is intercepted offline; raw text is absent from URLs and caches', async ({ page, context }) => {
  await ready(page);
  const network: string[] = [], ocr: string[] = [];
  context.on('response', response => {
    if (response.request().method() === 'POST' && !response.fromServiceWorker()) network.push(response.url());
  });
  page.on('request', request => { if (/\/ocr\//.test(request.url())) ocr.push(request.url()); });
  await context.setOffline(true);
  await share(page, sample);
  await expect(page.locator('article.draft')).toHaveCount(1);
  await expect(page.getByText('Текст получен через «Поделиться» и разобран без OCR.')).toHaveCount(0);
  expect(page.url()).not.toContain('share='); expect(page.url()).not.toContain('Оплата');
  expect(ocr).toEqual([]);
  expect(network).toEqual([]);
  const rawInCache = await page.evaluate(async marker => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (req.url.includes('receive-share') || decodeURIComponent(req.url).includes(marker)) return true;
        const res = await cache.match(req);
        if (res?.headers.get('content-type')?.includes('text/') && (await res.text()).includes(marker)) return true;
      }
    }
    return false;
  }, sample);
  expect(rawInCache).toBe(false);
  // The successful offline POST navigation proves interception, not Android registration.
});

test('new bank format and separate fee can be explicitly deferred without inventing classification', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button',{name:'Вставить SMS',exact:true}).click();
  await page.getByLabel('Вставьте одно или несколько банковских SMS').fill('Перевод 500р Комиссия 10р Счет*9012 Тест Баланс 1000р 12:00');
  await page.getByRole('button', { name: 'Разобрать текст SMS', exact: true }).click();
  const card = page.locator('article.draft');
  await expect(card.locator('.review-bank-meta')).toContainText('Комиссия 10 ₽');
  await card.getByRole('button', {name:'Другая',exact:true}).click();await card.getByLabel('Дата', { exact: true }).fill('2026-12-27');
  await card.getByRole('button', { name: 'Отложить классификацию', exact: true }).click();
  await expect(page.locator('.save-toast')).toContainText('Операция сохранена');
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.locator('article.operation')).toHaveCount(1);
  await expect(page.locator('article.operation')).toContainText('Перевод');
  await expect(page.locator('article.operation .allocation-summary')).toHaveCount(2);
});

test('shared images are accepted without silently invoking OCR or duplicating a text share', async ({ page }) => {
  await ready(page);
  const action = new URL('receive-share', page.url()).href;
  await externalSource(page);
  await page.evaluate(({ text, action }) => {
    const form = document.createElement('form'); form.method = 'POST'; form.enctype = 'multipart/form-data';
    form.acceptCharset = 'UTF-8';
    form.action = action;
    const input = document.createElement('input'); input.type = 'file'; input.name = 'images'; input.multiple = true;
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], 'synthetic.png', { type: 'image/png' }));
    input.files = transfer.files; const field = document.createElement('input'); field.name = 'text'; field.value = text;
    form.append(input, field); document.body.append(form); form.submit();
  }, { text: sample, action });
  await expect(page.locator('article.draft')).toHaveCount(1);
  await expect(page.getByAltText('Полученное изображение 1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Распознать полученные изображения' })).toBeVisible();
});

test('external share opens the app offline after its last page was closed', async ({ page, context }) => {
  await ready(page);
  const action = new URL('receive-share', page.url()).href;
  await page.close();
  const incoming = await context.newPage();
  await context.setOffline(true);
  await share(incoming, sample, action);
  await expect(incoming.locator('article.draft')).toHaveCount(1);
  await expect(incoming.locator('article.draft .review-bank-heading')).toContainText('125,50');
});

test('repeated share does not duplicate a reviewed saved operation', async ({ page }) => {
  await ready(page);
  await share(page, sample);
  await expect(page.locator('article.draft')).toHaveCount(1);
  await page.locator('article.draft').getByRole('button',{name:'Другая',exact:true}).click();await page.locator('article.draft').getByLabel('Дата', { exact: true }).fill('2026-12-27');
  await page.locator('article.draft').getByRole('button', { name: 'Отложить классификацию', exact: true }).click();
  await expect(page.locator('.save-toast')).toContainText('Операция сохранена');
  await share(page, sample);
  await expect(page.locator('article.draft')).toHaveCount(1);
  await page.locator('article.draft').getByRole('button',{name:'Другая',exact:true}).click();await page.locator('article.draft').getByLabel('Дата', { exact: true }).fill('2026-12-27');
  await page.locator('article.draft').getByRole('button', { name: 'Отложить классификацию', exact: true }).click();
  await expect(page.locator('article.draft')).toContainText('Операция уже существует');
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.locator('article.operation')).toHaveCount(1);
});

test('clipboard denial preserves the ordinary paste-and-parse path', async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { readText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
  }));
  await page.getByRole('button',{name:'Вставить SMS',exact:true}).click();
  await page.getByRole('button', { name: 'Вставить из буфера' }).click();
  await expect(page.getByRole('alert')).toContainText('системную команду «Вставить»');
  await page.getByLabel('Вставьте одно или несколько банковских SMS').fill(sample);
  await page.getByRole('button', { name: 'Разобрать текст SMS', exact: true }).click();
  await expect(page.locator('article.draft')).toHaveCount(1);
});

test('oversized external text fails locally and is not placed in the URL', async ({ page, context }) => {
  await ready(page);
  await context.setOffline(true);
  await share(page, 'x'.repeat(32_001));
  await expect(page.getByRole('alert')).toContainText('Не удалось принять данные');
  await expect(page.locator('article.draft')).toHaveCount(0);
  expect(page.url()).not.toContain('xxxx');
});
