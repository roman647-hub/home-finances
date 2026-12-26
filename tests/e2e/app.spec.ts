import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('manual review, persistence, duplicate detection, backup and offline relaunch', async ({ page, context }) => {
  const requests: string[] = [];
  context.on('request', request => requests.push(request.url()));
  await page.goto('/');
  await page.getByRole('button', { name: '+ Добавить вручную' }).click();
  const card = page.locator('article.draft');
  await card.getByLabel('Сумма, ₽').fill('123,45');
  await card.getByLabel('Дата', { exact: true }).fill('2026-12-18');
  await card.getByLabel('Время операции').fill('12:00');
  await card.getByLabel('Получатель / отправитель').fill('Тестовый магазин');
  await card.getByLabel('Карта / счет').fill('*1234');
  await page.getByRole('button', { name: 'Сохранить выбранные' }).click();
  await expect(page.getByRole('status')).toContainText('Сохранено: 1');
  await card.getByRole('checkbox', { name: 'Операция 1' }).check();
  await page.getByRole('button', { name: 'Сохранить выбранные' }).click();
  await expect(page.getByRole('status')).toContainText('Повторов пропущено: 1');
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.getByRole('heading', { name: 'Тестовый магазин', exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.getByRole('heading', { name: 'Тестовый магазин', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Хранение', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать копию' }).click();
  const backup = await download;
  expect(backup.suggestedFilename()).toMatch(/home-finances-.*\.json/);
  const backupPath = await backup.path();
  if (!backupPath) throw new Error('Backup download missing');
  const backupBuffer = await readFile(backupPath);
  await page.getByRole('button', { name: /^Операции/ }).click();
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await page.getByLabel('Получатель / отправитель').fill('Исправленный магазин');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Исправленный магазин', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.getByRole('button', { name: 'Да, удалить', exact: true }).click();
  await expect(page.getByText('Пока нет операций', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Хранение', exact: true }).click();
  await page.locator('.file-button input').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backupBuffer });
  await page.getByRole('button', { name: 'Подтвердить восстановление', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Восстановлено: 1');
  await page.locator('.file-button input').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backupBuffer });
  await page.getByRole('button', { name: 'Подтвердить восстановление', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Восстановлено: 0');
  await expect(page.getByText('Сохранены', { exact: true })).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Проверить автономную готовность' }).click();
  await expect(page.getByText('Выполнена', { exact: true })).toBeVisible({ timeout: 120_000 });
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: /^Операции/ }).click();
  await expect(page.getByRole('heading', { name: 'Тестовый магазин', exact: true })).toBeVisible();
  expect(requests.filter(url => !url.startsWith('http://localhost:4173/') && !url.startsWith('blob:'))).toEqual([]);
});

test('local screenshot OCR works after disconnecting the browser', async ({ page, context }) => {
  test.skip(!process.env.OCR_SCREENSHOT, 'Set OCR_SCREENSHOT to a local screenshot path');
  await page.goto('/');
  await page.getByRole('button', { name: 'Хранение', exact: true }).click();
  await expect(page.getByText('Сохранены', { exact: true })).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Проверить автономную готовность' }).click();
  await expect(page.getByText('Выполнена', { exact: true })).toBeVisible({ timeout: 120_000 });
  await context.setOffline(true);
  await page.reload();
  await page.locator('#screenshot').setInputFiles(process.env.OCR_SCREENSHOT!);
  await page.getByRole('button', { name: /Распознать на устройстве/ }).click();
  if (process.env.OCR_EXPECTED_COUNT) {
    await expect(page.locator('article.draft')).toHaveCount(Number(process.env.OCR_EXPECTED_COUNT), { timeout: 180_000 });
  } else {
    await expect(page.locator('article.draft').nth(1)).toBeVisible({ timeout: 180_000 });
  }
});
