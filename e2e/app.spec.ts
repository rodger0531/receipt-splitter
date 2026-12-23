import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const receiptImage = fileURLToPath(new URL('./fixtures/synthetic-receipt.jpg', import.meta.url));
// Another shop's e-invoice: two QR codes (generated with the `qrcode` package) for 有機豆漿 2 × 89, 全麥吐司 120 and 香蕉 82,
// NT$380, seller 22099131; no Costco receipt in the photo.
const invoiceImage = fileURLToPath(new URL('./fixtures/einvoice-other-shop.jpg', import.meta.url));
// The same receipt saved as HEIC (an iPhone's format), which Chromium cannot decode on its own.
const receiptHeic = fileURLToPath(new URL('./fixtures/synthetic-receipt.heic', import.meta.url));

/** Fails the test if the app talks to anything but its own origin. */
function guardNetwork(page: Page) {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['localhost', '127.0.0.1'].includes(u.hostname) && !u.protocol.startsWith('blob') && !u.protocol.startsWith('data')) external.push(r.url());
  });
  return () => expect(external, 'external requests').toEqual([]);
}

async function seedPeopleAndSession(page: Page, opts: { defaultR?: boolean; members?: string[] } = {}) {
  await page.goto('./#/people');
  await page.getByRole('button', { name: /新增 R、J、C/ }).click();
  await expect(page.getByText('家用', { exact: true })).toBeVisible();
  await page.goto('./#/new');
  for (const name of opts.members ?? ['R', 'J']) await page.getByRole('button', { name, exact: true }).click();
  if (opts.defaultR) await page.getByLabel('預設成員').selectOption({ label: 'R' });
  await page.getByLabel('名稱').fill('E2E trip');
  await page.getByRole('button', { name: '建立' }).click();
  await expect(page.getByRole('heading', { name: 'E2E trip' })).toBeVisible();
}

async function addLine(page: Page, description: string, amount: string) {
  await page.getByRole('button', { name: '新增品項' }).click();
  const card = page.locator('li').filter({ has: page.getByLabel('品名') }).last();
  await card.getByLabel('品名').fill(description);
  await card.getByLabel('品名').blur();
  await card.getByLabel('金額', { exact: true }).fill(amount);
  await card.getByLabel('金額', { exact: true }).blur();
  await expect(page.getByText(description, { exact: true }).first()).toBeVisible();
}

test('manual receipt: enter, review, assign, settle, survive reload, no network', async ({ page }) => {
  const noExternal = guardNetwork(page);
  await seedPeopleAndSession(page, { defaultR: true, members: ['R', 'J', 'C'] });

  await page.getByRole('button', { name: '手動新增收據' }).click();
  await addLine(page, '衛生紙', '419');
  await addLine(page, '櫻桃', '399');
  await page.getByLabel('收據總金額').fill('818');
  await page.getByLabel('收據總金額').blur();
  await expect(page.getByRole('status').getByText('與總額相符')).toBeVisible();
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R', exact: true }).click();
  // The green button confirms the receipt and goes straight on to assigning; there is no separate 完成.
  await expect(page.getByRole('button', { name: '完成', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '分配品項' }).last().click();
  await expect(page.getByRole('heading', { level: 1, name: '分配' })).toBeVisible();
  const row = page.locator('section').filter({ hasText: '衛生紙' }).last();
  const j = row.getByRole('button', { name: 'J', exact: true });
  const r = row.getByRole('button', { name: 'R', exact: true });
  const c = row.getByRole('button', { name: 'C', exact: true });
  await j.click();
  await expect(j).toHaveAccessibleDescription('1/1');
  await expect(j).toHaveCSS('background-image', 'none');
  await r.click();
  await expect(j).toHaveAccessibleDescription('1/2');
  await expect(r).toHaveAccessibleDescription('1/2');
  // Every split draws its part as a pie on the rim; the initials sit on a solid hub in the member's colour, never cut by a
  // slice edge. The line under the name says who splits it and the amount each.
  const hub = j.locator('span', { hasText: 'J' });
  await expect(j).toHaveCSS('background-image', /conic-gradient\(.*180deg/);
  await expect(j).not.toHaveCSS('background-image', /(rgb\(255, 255, 255\)|white) 180deg/);
  await expect(hub).toHaveCSS('background-image', 'none');
  await expect(hub).toHaveCSS('background-color', await j.evaluate((el) => getComputedStyle(el).borderTopColor));
  await expect(row).toContainText('R·J 平分 · 各 NT$209.50');
  await c.click();
  for (const chip of [j, r, c]) await expect(chip).toHaveAccessibleDescription('1/3');
  await expect(j).toHaveCSS('background-image', /conic-gradient\(.*120deg/);
  await expect(row).toContainText('全部人平分 · 各 NT$139.67');
  await r.click();
  await expect(j).toHaveAccessibleDescription('1/2');
  await expect(j).toHaveCSS('background-image', /conic-gradient\(.*180deg/);
  await expect(r).toHaveCSS('background-image', 'none');
  await c.click();
  await expect(j).toHaveAccessibleDescription('1/1');
  await expect(j).toHaveCSS('background-image', 'none');
  await expect(row).toContainText('歸 J');
  // 全 is a toggle: everyone on, then everyone off.
  const all = row.getByRole('button', { name: '全部人', exact: true });
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  for (const chip of [j, r, c]) await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  for (const chip of [j, r, c]) await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await j.click();
  await expect(j).toHaveAccessibleDescription('1/1');
  // A custom split shows each member's percentage on the same ring: J 1 : R 3 → 25% / 75%.
  await row.getByRole('button', { name: '自訂比例', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('R', { exact: true }).fill('3');
  await sheet.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(j).toHaveAccessibleDescription('25%');
  await expect(r).toHaveAccessibleDescription('75%');
  await expect(j).toHaveCSS('background-image', /conic-gradient\(.*90deg/);
  await expect(r).toHaveCSS('background-image', /conic-gradient\(.*270deg/);
  await expect(row).toContainText('R NT$314.25 · J NT$104.75');
  // A custom split with everyone on it: 全 would clear it, so it asks first. Cancel keeps the numbers.
  await all.click();
  await row.getByRole('button', { name: '自訂比例', exact: true }).click();
  await sheet.getByLabel('R', { exact: true }).fill('2');
  await sheet.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(r).toHaveAccessibleDescription('50%');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await all.click();
  await expect(page.getByRole('dialog')).toContainText('自訂比例');
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  await expect(r).toHaveAccessibleDescription('50%');
  // Back to J alone: 全 (confirmed: nobody), J.
  await all.click();
  await page.getByRole('dialog').getByRole('button', { name: '確認' }).click();
  for (const chip of [j, r, c]) await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await j.click();
  await expect(j).toHaveAccessibleDescription('1/1');
  // 衛生紙 → J; 櫻桃 stays with the default member R.
  await expect(page.getByText('預設給 R')).toBeVisible();
  await expect(page.getByRole('button', { name: /其餘給/ })).toHaveCount(0);
  await page.getByRole('button', { name: '分配合計' }).click();
  await expect(page.getByRole('dialog')).toContainText('NT$399');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '結算', exact: true }).click();
  const transfer = page.getByRole('listitem').filter({ hasText: 'J → R' });
  await expect(transfer).toContainText('NT$419');
  // The shareable summary lists each person's lines.
  await expect(page.locator('pre')).toContainText('👤 J｜應付 NT$419');
  await expect(page.locator('pre')).toContainText('・衛生紙 419');
  await expect(page.locator('pre')).toContainText('・櫻桃 399');

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async () => { throw new DOMException('Blocked', 'NotAllowedError'); } },
  }));
  await page.getByRole('button', { name: '複製摘要' }).click();
  const fallback = page.getByRole('dialog');
  await expect(fallback.getByRole('alert')).toContainText('無法複製');
  await expect(fallback.getByRole('textbox')).toHaveValue(await page.locator('pre').innerText());
  await fallback.getByRole('button', { name: '選取全文' }).click();
  expect(await fallback.locator('textarea').evaluate((el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart)).toBeGreaterThan(0);
  await page.reload();
  await expect(transfer).toBeVisible();
  noExternal();
});

test('assign: each receipt folds away on its own', async ({ page }) => {
  await seedPeopleAndSession(page, { defaultR: true });
  for (const [name, amount] of [['衛生紙', '419'], ['櫻桃', '399']]) {
    await page.getByRole('button', { name: '手動新增收據' }).click();
    await addLine(page, name!, amount!);
    await page.getByRole('button', { name: '返回' }).click();
  }
  await page.getByRole('button', { name: '分配品項' }).click();

  const first = page.getByRole('button', { name: /^1\. 手動/ });
  const second = page.getByRole('button', { name: /^2\. 手動/ });
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('衛生紙', { exact: true })).toBeVisible();

  await first.click();
  await expect(first).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('衛生紙', { exact: true })).toBeHidden();
  await expect(first).toContainText('含預設 1 項');
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('櫻桃', { exact: true })).toBeVisible();

  await first.click();
  await expect(page.getByText('衛生紙', { exact: true })).toBeVisible();
});

test('home: the backup reminder sits below the sessions', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.goto('./');
  const session = page.getByRole('button', { name: 'E2E trip', exact: true });
  const reminder = page.getByText('請定期備份');
  await expect(session).toBeVisible();
  await expect(reminder).toBeVisible();
  expect((await reminder.boundingBox())!.y).toBeGreaterThan((await session.boundingBox())!.y);
});

test('quick start: photo from the home screen → scanned, added, assign → share', async ({ page }) => {
  test.setTimeout(240_000);
  const noExternal = guardNetwork(page);
  const logs: string[] = [];
  page.on('console', (m) => logs.push(m.text()));
  await page.goto('./#/people');
  await page.getByRole('button', { name: /新增 R、J、C/ }).click();
  await expect(page.getByText('家用', { exact: true })).toBeVisible();
  await page.goto('./');
  // One tap on 選擇照片 in the 拍照分帳 card opens the picker; choosing the photo starts everything else.
  await page.locator('label', { hasText: '選擇照片' }).locator('input[type=file]').setInputFiles(receiptImage);
  // A clean scan (total matches) is added at once; the page stays, with the session named after the receipt, until
  // 分配品項 is tapped.
  await expect(page.getByText('已加入 1 張收據')).toBeVisible({ timeout: 200_000 });
  await expect(page.getByLabel('名稱')).toHaveValue('Costco 10/07');
  await page.getByRole('button', { name: '分配品項' }).click();
  await expect(page.getByRole('heading', { name: '分配' })).toBeVisible();
  await expect(page.getByText('超能量電池').first()).toBeVisible();
  // PaddleOCR read the text (not the Tesseract fallback).
  expect(logs.filter((l) => l.startsWith('PaddleOCR'))).toEqual([expect.stringMatching(/^PaddleOCR ready/)]);
  // Everything to J, then settle.
  await page.getByRole('button', { name: /其餘給/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'J', exact: true }).click();
  await expect(page.getByText(/4 項 → J/)).toBeVisible();
  await page.getByRole('button', { name: '結算', exact: true }).click();
  // First session ever: no payer to reuse, so it is asked for right here.
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R', exact: true }).click();
  // Unconfirmed OCR readings block sharing: confirm the flagged line, then come back.
  // (Whether the scan flags a line depends on the OCR reading; confirm any that are.)
  const toCheck = page.getByText(/還有 \d+ 個品項待確認/);
  if (await toCheck.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: '前往' }).click();
    for (const b of await page.getByRole('button', { name: /^正確:/ }).all()) await b.click();
    await page.getByRole('button', { name: '返回' }).click();
    await page.getByRole('button', { name: /結算/ }).click();
  }
  await expect(page.locator('pre')).toContainText('👤 J｜應付 NT$2,296');
  await expect(page.locator('pre')).toContainText('・台灣松阪豬肉 1,211');
  await expect(page.getByRole('button', { name: '複製摘要' })).toBeVisible();
  noExternal();
});

test('a HEIC photo (iPhone) is decoded where the browser cannot, from the app\'s own copy of libheif, and scanned', async ({ page }) => {
  test.setTimeout(240_000);
  const noExternal = guardNetwork(page);
  await seedPeopleAndSession(page);
  // The picker offers HEIC by name too (some systems give .heic files no image type).
  await expect(page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]')).toHaveAttribute('accept', /\.heic/);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(receiptHeic);
  await expect(page.getByText('已加入 1 張收據')).toBeVisible({ timeout: 200_000 });
  await page.getByRole('button', { name: '分配品項' }).click();
  await expect(page.getByText('超能量電池').first()).toBeVisible();
  noExternal();
});

test('session page: scan photos from the main button, payer chips', async ({ page }) => {
  test.setTimeout(240_000);
  await seedPeopleAndSession(page);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(receiptImage);
  await expect(page.getByText('已加入 1 張收據')).toBeVisible({ timeout: 200_000 });
  // A name someone typed is kept; the receipts' name is offered.
  await expect(page.getByLabel('名稱')).toHaveValue('E2E trip');
  await expect(page.getByRole('button', { name: '改用「Costco 10/07」' })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByText('與總額相符')).toBeVisible();
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'J', exact: true }).click();
  await expect(page.getByRole('radiogroup', { name: '付款人' }).getByRole('radio', { checked: true })).toContainText('J');
  // Tapping the payment mode that is already selected keeps the saved payer and amounts.
  await page.getByText(/1\. 賣場/).click();
  await page.getByRole('tab', { name: '一人付款' }).click();
  await expect(page.getByRole('radiogroup', { name: '付款人' }).getByRole('radio', { checked: true })).toContainText('J');
  await page.getByRole('tab', { name: '分開付款' }).click();
  await expect(page.getByRole('textbox', { name: 'J', exact: true })).toHaveValue('2296');
  await page.getByRole('tab', { name: '分開付款' }).click();
  await expect(page.getByRole('textbox', { name: 'J', exact: true })).toHaveValue('2296');
});

test('the same receipt photographed twice is asked about, not charged twice', async ({ page }) => {
  test.setTimeout(240_000);
  await seedPeopleAndSession(page);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles([receiptImage, receiptImage]);
  await expect(page.getByText(/可能與「E2E trip」.*的收據重複/)).toBeVisible({ timeout: 200_000 });
  await expect(page.getByRole('checkbox')).not.toBeChecked();
  await page.getByRole('button', { name: '加入分帳' }).click();
  await expect(page.getByText('已加入 1 張收據')).toBeVisible();
});

test('leaving Capture during a scan stops it: no receipt added, no redirect', async ({ page }) => {
  test.setTimeout(120_000);
  await seedPeopleAndSession(page);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(receiptImage);
  await expect(page.getByRole('heading', { name: '拍照辨識' })).toBeVisible();
  await expect(page.getByRole('status')).toBeVisible(); // scanning
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: 'E2E trip' })).toBeVisible();
  await page.waitForTimeout(10_000); // longer than a scan takes
  await expect(page.getByRole('heading', { name: 'E2E trip' })).toBeVisible();
  await expect(page.getByText('還沒有收據。')).toBeVisible();
});

test('Data Saver: PaddleOCR is not downloaded; the scan reads with Tesseract', async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  const models: string[] = [];
  page.context().on('request', (r) => {
    if (/\.onnx$/.test(r.url())) models.push(r.url());
  });
  const logs: string[] = [];
  page.on('console', (m) => logs.push(m.text()));
  await seedPeopleAndSession(page);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(receiptImage);
  // Added at once (its total matched), or waiting for 加入分帳.
  await expect(page.getByText(/已加入 \d+ 張收據/).or(page.getByRole('button', { name: '加入分帳' }))).toBeVisible({ timeout: 200_000 });
  expect(models).toEqual([]);
  expect(logs.some((l) => l.startsWith('PaddleOCR unavailable') && l.includes('Data Saver'))).toBe(true);
});

test('works offline after the first load', async ({ page, context }) => {
  await page.goto('./');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // now controlled by the service worker
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // The preview server sends no COOP/COEP (like GitHub Pages): the service worker isolates the page.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  // PaddleOCR is fetched into its cache in the background while online.
  const paddleFiles = await page.evaluate(async () => ['ocr/paddle.json', ...((await (await fetch('ocr/paddle.json')).json()) as { files: string[] }).files.map((f) => `ocr/${f}`)]);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('ocr-paddle')).keys()).length), { timeout: 60_000 }).toBe(paddleFiles.length);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: /新增分帳/ })).toBeVisible();
  await seedPeopleAndSession(page);
  await expect(page.getByText('離線中')).toBeVisible();
  // The lazily loaded capture page and the OCR assets are precached.
  await page.goto(`${page.url()}/capture`);
  await expect(page.getByRole('heading', { name: '拍照辨識' })).toBeVisible();
  const urls = ['ocr/tessdata/chi_tra.traineddata.gz', 'ocr/worker.min.js', 'ocr/core/tesseract-core-simd-lstm.wasm.js', ...paddleFiles];
  const cached = await page.evaluate(async (urls) => Promise.all(urls.map(async (u) => (await fetch(u)).ok)), urls);
  expect(cached).toEqual(urls.map(() => true));
});

test('backup round trip; a malformed file changes nothing', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.goto('./#/settings');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '匯出備份' }).click()]);
  const path = await download.path();

  const input = page.locator('input[type=file][accept*=json]');
  await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"nope"}') });
  await expect(page.getByText('這不是有效的備份檔')).toBeVisible();

  await input.setInputFiles(path);
  await expect(page.getByText(/4 位成員、0 個組合、1 筆分帳/)).toBeVisible();
  await page.getByRole('button', { name: '全部取代' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '確認' }).click();
  await expect(page.getByText('已還原。')).toBeVisible();
  await page.goto('./');
  await expect(page.getByText('E2E trip')).toBeVisible();
});

test('appearance: dark from Settings survives a reload; "match phone" follows the phone', async ({ page }) => {
  const html = page.locator('html');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('./#/settings');
  await expect(html).toHaveAttribute('data-mode', 'light');
  const appearance = page.getByLabel('外觀');
  await appearance.selectOption('dark');
  await expect(html).toHaveAttribute('data-mode', 'dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#020617');
  // Set before the first paint (index.html), so no light flash on reload.
  await page.reload();
  await expect(html).toHaveAttribute('data-mode', 'dark');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'dark');
  await appearance.selectOption('system');
  await expect(html).toHaveAttribute('data-mode', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveAttribute('data-mode', 'dark');
});

test('e-invoice QR codes: another shop\'s invoice becomes the receipt', async ({ page }) => {
  test.setTimeout(240_000);
  const noExternal = guardNetwork(page);
  await seedPeopleAndSession(page);
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(invoiceImage);
  // Every item is in the codes and they add up: added straight away.
  await expect(page.getByText('已加入 1 張收據')).toBeVisible({ timeout: 200_000 });
  await page.getByRole('button', { name: '分配品項' }).click();
  for (const name of ['有機豆漿', '全麥吐司', '香蕉']) await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await page.getByText(/1\. 統編 22099131 · 2026-12-05/).click();
  await expect(page.getByText('發票 QR NT$380')).toBeVisible();
  await page.locator('summary').filter({ hasText: '收據資訊' }).click();
  await expect(page.getByLabel('商店')).toHaveValue('統編 22099131');
  // Naming the shop: remembered for its tax ID. (This session was named by hand, so its name stays.)
  await page.getByLabel('商店').fill('巷口超市');
  await page.getByLabel('商店').blur();
  await expect(page.getByRole('heading', { name: /巷口超市/ })).toBeVisible();
  // In a new session the same invoice needs an explicit override before it can be added.
  await page.goto('./#/new');
  await page.getByRole('button', { name: 'R', exact: true }).click();
  await page.getByRole('button', { name: '建立' }).click();
  await page.locator('label', { hasText: '拍照辨識' }).locator('input[type=file]').setInputFiles(invoiceImage);
  await expect(page.getByText(/可能與.*重複/)).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: '加入分帳' })).toBeDisabled();
  await page.getByRole('checkbox', { name: '仍要加入這張收據' }).check();
  await page.getByRole('button', { name: '加入分帳' }).click();
  await expect(page.getByText('已加入 1 張收據')).toBeVisible();
  await expect(page.getByText(/1\. 巷口超市/)).toBeVisible();
  await expect(page.getByLabel('名稱')).toHaveValue('巷口超市 12/05');
  noExternal();
});

test('assign: reset all; home: a long press on a session opens its menu without opening it', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await addLine(page, '衛生紙', '419');
  await addLine(page, '櫻桃', '399');
  await page.getByLabel('收據總金額').fill('818');
  await page.getByLabel('收據總金額').blur();
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R', exact: true }).click();
  await page.getByRole('button', { name: '分配品項' }).last().click();
  const row = (name: string) => page.locator('section').filter({ has: page.getByText(name, { exact: true }) }).last();
  await expect(page.getByRole('button', { name: '全部重設' })).toHaveCount(0); // nothing to reset yet
  await row('衛生紙').getByRole('button', { name: 'J', exact: true }).click();
  await row('櫻桃').getByRole('button', { name: 'R', exact: true }).click();
  await expect(page.getByText('已分配 2 / 2 項')).toBeVisible();
  await page.getByLabel('篩選品項').selectOption('unassigned');
  await expect(page.getByText('全部分配完成')).toBeVisible();
  await page.getByRole('button', { name: '查看全部' }).click();
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('button', { name: '全部重設' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '確認' }).click();
  await expect(page.getByText('已分配 0 / 2 項')).toBeVisible();
  await expect(row('衛生紙').getByRole('button', { name: 'J', exact: true })).toHaveAttribute('aria-pressed', 'false');

  await page.evaluate(() => scrollTo(0, 0)); // on a short screen (iPhone) the bar shows the title until the top
  await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '首頁' }).click();
  const item = page.getByRole('main').getByRole('listitem').filter({ hasText: 'E2E trip' });
  await expect(item).toBeVisible();
  const box = (await item.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  const menu = page.getByRole('dialog', { name: 'E2E trip' });
  await expect(menu.getByRole('button', { name: '複製一份' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增分帳（自選成員）' })).toBeVisible(); // still home
  // A return started from the menu opens its sheet (the menu closes first).
  await menu.getByRole('button', { name: '退貨…' }).click();
  await expect(page.getByRole('dialog', { name: '退貨' })).toBeVisible();
  await page.keyboard.press('Escape');
  await item.click({ button: 'right' }); // a right-click opens the menu too
  await menu.getByRole('button', { name: '開啟' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E2E trip' })).toBeVisible();
});

/** A session of R and J on `date` with one reviewed manual receipt, paid by R. */
async function trip(page: Page, name: string, date: string, lines: [string, string][]) {
  await page.goto('./#/new');
  for (const m of ['R', 'J']) await page.getByRole('button', { name: m, exact: true }).click();
  await page.getByLabel('名稱').fill(name);
  await page.getByLabel('日期').fill(date);
  await page.getByRole('button', { name: '建立' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('button', { name: '手動新增收據' }).click();
  for (const [d, a] of lines) await addLine(page, d, a);
  await page.getByLabel('收據總金額').fill(String(lines.reduce((s, [, a]) => s + Number(a), 0)));
  await page.getByLabel('收據總金額').blur();
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R', exact: true }).click();
  await page.getByRole('button', { name: '分配品項' }).last().click(); // confirms it, on to assigning
  await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name }).click();
}

test('across trips: suggested splits, price changes, a return, and monthly spending', async ({ page }) => {
  // The return is dated "today", and Insights opens on the latest month: pin today to the trips' month.
  await page.clock.setFixedTime(new Date('2026-12-07T10:00:00+08:00'));
  const noExternal = guardNetwork(page);
  await page.goto('./#/people');
  await page.getByRole('button', { name: /新增 R、J、C/ }).click();
  await expect(page.getByText('家用', { exact: true })).toBeVisible();

  // Trip 1: 鮮奶 to J, 洗衣精 shared.
  await trip(page, 'Trip 1', '2026-11-02', [['鮮奶', '99'], ['洗衣精', '400']]);
  await page.getByRole('button', { name: '分配品項' }).click();
  // A line's card (the innermost section around its name).
  const row = (name: string) => page.locator('section').filter({ has: page.getByText(name, { exact: true }) }).last();
  await row('鮮奶').getByRole('button', { name: 'J', exact: true }).click();
  await row('洗衣精').getByRole('button', { name: '全部人' }).click();
  await page.getByRole('button', { name: '結算', exact: true }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'J → R' })).toContainText('NT$299');

  // Trip 2: the same items. Review shows 鮮奶 went up; Assign suggests last time's splits.
  await trip(page, 'Trip 2', '2026-12-01', [['鮮奶', '109'], ['洗衣精', '400']]);
  await page.getByText(/1\. 手動/).click();
  await expect(page.getByText('漲 NT$10（11/02 NT$99）')).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await page.getByRole('button', { name: '分配品項' }).click();
  await expect(page.getByText('2 項可依過去的分法套用')).toBeVisible();
  await expect(row('鮮奶')).toContainText('建議：J（上次）');
  await page.getByRole('button', { name: '全部套用' }).click();
  await expect(page.getByText('已分配 2 / 2 項')).toBeVisible();
  await expect(row('鮮奶')).toContainText('歸 J');

  // Return the shared 洗衣精 from Trip 2: R got the refund and passes on J's half.
  await page.getByRole('button', { name: '返回' }).click();
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('button', { name: '退貨…' }).click();
  await page.getByRole('dialog').getByText('洗衣精').click();
  await page.getByRole('dialog').getByRole('button', { name: '建立退貨 · NT$400' }).click();
  // The return sits under its trip: 首頁 › … › 退貨 · Trip 2 ›, the trip folded into "…".
  const where = page.getByRole('navigation', { name: '目前位置' });
  await expect(where).toContainText('退貨 · Trip 2');
  await expect(page.getByRole('listitem').filter({ hasText: 'R → J' })).toContainText('NT$200');
  const folded = where.getByRole('button', { name: /收起的 1 層/ });
  // Opening moves focus into the list; Escape closes it and puts focus back on "…"; so does a tap outside.
  await folded.click();
  await expect(where.getByRole('link', { name: 'Trip 2', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(folded).toHaveAttribute('aria-expanded', 'false');
  await expect(folded).toBeFocused();
  await folded.click();
  await page.getByRole('heading', { level: 1, name: '結算' }).click();
  await expect(folded).toHaveAttribute('aria-expanded', 'false');
  await folded.click();
  await where.getByRole('link', { name: 'Trip 2', exact: true }).click();
  await page.getByRole('button', { name: '分配品項' }).click();
  await expect(row('洗衣精')).toContainText('已退 NT$400');

  // From the return's own page, its trip in the trail opens at the trip's top (session to session, same kind of page).
  await page.getByRole('button', { name: '返回' }).click();
  await page.getByRole('button', { name: /· 1 項/ }).click();
  await where.getByRole('link', { name: '退貨 · Trip 2' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '退貨 · Trip 2' })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 480 });
  await page.evaluate(() => window.scrollTo(0, 20));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(20);
  await where.getByRole('link', { name: 'Trip 2', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Trip 2' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  // Insights: December is Trip 2 less the return; the price change is listed.
  await page.goto('./');
  await page.getByRole('button', { name: '統計' }).click();
  await expect(page.getByRole('heading', { name: '2026 年 12 月' })).toBeVisible();
  await expect(page.getByText('NT$109', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('鮮奶')).toBeVisible();
  await expect(page.getByText('漲 NT$10')).toBeVisible();
  noExternal();
});

test('breadcrumbs: where each page is, every level a link; Home alone has no ›', async ({ page }) => {
  await seedPeopleAndSession(page);
  const where = page.getByRole('navigation', { name: '目前位置' });
  // The session page: Home only, with no separator after it.
  await expect(where.getByRole('link')).toHaveText(['首頁']);
  await expect(where.locator('li[aria-hidden="true"]')).toHaveCount(0);
  await page.goto(`${page.url()}/assign`); // an empty session offers only scanning
  // Assign: 首頁 › E2E trip ›, then the title.
  await expect(where.getByRole('link')).toHaveText(['首頁', 'E2E trip']);
  await expect(where.locator('li[aria-hidden="true"]')).toHaveCount(2);
  await expect(page.getByRole('heading', { level: 1, name: '分配' })).toBeVisible();
  await where.getByRole('link', { name: 'E2E trip' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E2E trip' })).toBeVisible();
  await where.getByRole('link', { name: '首頁' }).click();
  await expect(page.getByRole('button', { name: '新增分帳（自選成員）' })).toBeVisible();

  // Scrolled past the large title, the bar shows the title in place of the trail; back at the top, the trail again.
  await page.setViewportSize({ width: 375, height: 600 });
  await page.goto('./#/settings');
  await expect(where).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(where).toHaveCount(0);
  await expect(page.locator('header span[aria-hidden="true"]', { hasText: '設定' })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(where).toBeVisible();
});

test('splash: once per visit, announced and focused, stamped, burns away, skips on tap or key, fades with reduced motion', async ({ page, context }) => {
  // Record short-lived mask states in the page so a remote poll cannot miss them.
  type Seen = { stamp: number; primed: number; started: number; images: string[]; positions: string[]; released: boolean };
  await page.addInitScript(() => {
    const seen: Seen = { stamp: 0, primed: 0, started: 0, images: [], positions: [], released: false };
    Object.assign(window, { splashSeen: seen });
    const observer = new MutationObserver(() => {
      const el = document.querySelector<HTMLElement>('[data-testid=splash]');
      if (!el) {
        if (seen.stamp) observer.disconnect();
        return;
      }
      if (!seen.stamp && document.querySelector('[data-testid=splash-stamp]')) seen.stamp = performance.now();
      const mask = el.style.getPropertyValue('mask-image');
      if (!seen.primed && /blob:.*linear-gradient/.test(mask)) seen.primed = performance.now();
      if (mask.includes('blob:') && !mask.includes('linear-gradient')) {
        if (!seen.started) seen.started = performance.now();
        seen.images.push(mask);
        seen.positions.push(el.style.getPropertyValue('mask-position'));
        if (document.activeElement !== el && getComputedStyle(el).pointerEvents === 'none') seen.released = true;
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
  });
  await page.goto('./');
  const splash = page.getByTestId('splash');
  // From 2 to 5 am (wherever this runs) it asks what you are doing up instead.
  await expect(splash).toHaveAccessibleName(/OnlyFunds：(沒有情色，只有金額。No nudity\. Just numbers\.|這麼晚還在分帳？Splitting bills at this hour\?)/);
  await expect(splash).toBeFocused();
  await expect(splash).toHaveCount(0, { timeout: 6000 });
  const seen = await page.evaluate(() => (window as unknown as { splashSeen: Seen }).splashSeen);
  expect(seen.stamp).toBeGreaterThan(0);
  expect(seen.primed).toBeGreaterThan(seen.stamp);
  expect(seen.primed).toBeGreaterThanOrEqual(550);
  expect(seen.started).toBeGreaterThan(seen.primed);
  expect(new Set(seen.images).size).toBe(1);
  expect(new Set(seen.positions).size).toBeGreaterThan(1);
  expect(seen.released).toBe(true);
  await page.getByRole('button', { name: '設定' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible();
  await expect(splash).toHaveCount(0);
  // A reload in the same tab (an update, iOS reopening the app) does not show it again.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible();
  await expect(splash).toHaveCount(0);
  // The skip key must not focus or activate controls underneath.
  const keys = await context.newPage();
  await keys.goto('./');
  await expect(keys.getByTestId('splash')).toBeFocused();
  const home = keys.url();
  await keys.keyboard.press('Shift+Tab');
  await keys.keyboard.press('Enter');
  await expect(keys.getByTestId('splash')).toHaveCount(0, { timeout: 3000 });
  expect(keys.url()).toBe(home);
  await keys.close();
  // A new visit (another tab) does; a tap dismisses it immediately.
  const second = await context.newPage();
  await second.goto('./');
  await second.getByTestId('splash').click();
  await expect(second.getByTestId('splash-stamp')).toHaveCount(0);
  await expect(second.getByTestId('splash')).toHaveCount(0, { timeout: 3000 });
  // So does any key.
  const third = await context.newPage();
  await third.goto('./');
  await expect(third.getByTestId('splash')).toBeFocused();
  await third.keyboard.press('x');
  await expect(third.getByTestId('splash')).toHaveCount(0, { timeout: 3000 });
  // With reduced motion the stamp just appears, nothing jolts or burns, and the splash fades quickly; a key skips it
  // at once. The page's clock is paused and stepped, so the splash cannot close while its styles are read.
  const start = new Date('2026-01-01T13:00:00'); // not at night
  await context.clock.install({ time: new Date(start.getTime() - 60_000) });
  await context.clock.pauseAt(start);
  const reduced = async () => {
    const p = await context.newPage();
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto('./');
    return p;
  };
  const fourth = await reduced();
  const still = fourth.getByTestId('splash');
  await expect(still).toBeVisible();
  expect(await still.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe('none');
  const stamp = fourth.getByTestId('splash-stamp');
  await fourth.clock.runFor(179);
  await expect(stamp).toHaveCount(0);
  await fourth.clock.runFor(1);
  await expect(stamp).toBeVisible();
  expect(await stamp.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  // The receipt (the stamp's hidden ancestor) does not jolt either.
  expect(await stamp.evaluate((el) => getComputedStyle(el.closest('[aria-hidden]')!).animationName)).toBe('none');
  await fourth.clock.runFor(519);
  await expect(stamp).toBeVisible();
  await fourth.clock.runFor(1);
  expect(await still.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe('opacity');
  await expect(still).not.toBeFocused();
  expect(await still.evaluate((el) => el.style.getPropertyValue('mask-image'))).toBe('');
  await fourth.clock.runFor(200);
  await expect(still).toHaveCount(0);
  const fifth = await reduced();
  await expect(fifth.getByTestId('splash')).toBeVisible();
  await fifth.keyboard.press('x');
  await expect(fifth.getByTestId('splash')).toHaveCount(0);
  await page.getByLabel('顯示開場動畫').uncheck();
  const next = await context.newPage();
  await next.goto('./');
  await expect(next.getByRole('button', { name: '設定' })).toBeVisible();
  await expect(next.getByTestId('splash')).toHaveCount(0);
});

test('splash extras: a different stamp each visit, a crumpled one at 3 am, and holding the fire puts it out', async ({ context }) => {
  const visit = async (time: string) => {
    const p = await context.newPage();
    await p.clock.setFixedTime(new Date(time));
    await p.goto('./');
    return p;
  };
  // Never the same stamp twice in a row (remembered on the device, like Home's slogan).
  const stamps: string[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await visit('2026-01-01T12:00:00');
    stamps.push(await p.getByTestId('splash-stamp').innerText({ timeout: 3000 }));
    await p.close();
  }
  expect(stamps[1]).not.toBe(stamps[0]);
  expect(stamps[2]).not.toBe(stamps[1]);
  // From 2 to 5 am: what are you doing up, on a crumpled receipt.
  const night = await visit('2026-01-01T03:00:00');
  await expect(night.getByTestId('splash')).toHaveAccessibleName(/這麼晚還在分帳？Splitting bills at this hour\?/);
  await expect(night.getByTestId('splash-creases')).toBeAttached();
  await night.close();
  // Held while it burns (before most of it has gone), the fire goes out, the receipt objects, and the splash fades.
  // Pressed on the stamped receipt and held through the start of the burn, so no race with how fast it burns.
  const p = await visit('2026-01-01T12:00:00');
  const splash = p.getByTestId('splash');
  await expect(p.getByTestId('splash-stamp')).toBeVisible({ timeout: 3000 });
  const box = (await splash.boundingBox())!;
  await p.mouse.move(box.x + box.width / 2, box.y + box.height * 0.9);
  await p.mouse.down();
  await expect(p.getByTestId('splash-doused')).toBeVisible({ timeout: 4000 });
  await p.mouse.up();
  await expect(p.getByTestId('splash-doused')).toContainText('還沒結清，不准燒');
  await expect(splash).toHaveCount(0, { timeout: 4000 });
});

test('a page whose code failed to load shows the error, and loads once left and opened again', async ({ page }) => {
  let blocked = true;
  // The Settings page's own chunk fails (a dropped connection) until `blocked` is lifted.
  await page.route(/\/assets\/SettingsPage-[^/]+\.js$/, (route) => (blocked ? route.abort('internetdisconnected') : route.continue()));
  await page.goto('./#/settings');
  await expect(page.getByRole('alert').getByRole('heading', { name: '這個頁面出了問題' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新載入' })).toBeVisible();

  blocked = false;
  await page.getByRole('alert').getByRole('button', { name: '首頁' }).click();
  await expect(page.getByRole('button', { name: '新增分帳（自選成員）' })).toBeVisible();
  await page.getByRole('button', { name: '設定' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '設定' })).toBeVisible();
});

test('home: resume goes straight to capture, trip menus open by keyboard, and quick expenses settle', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.goto('./#/');
  const item = page.getByRole('listitem').filter({ hasText: 'E2E trip' });
  await item.getByRole('button', { name: /的行程選單/ }).press('Enter');
  const menu = page.getByRole('dialog', { name: 'E2E trip' });
  await expect(menu.getByRole('button', { name: '複製一份' })).toBeVisible();
  await page.keyboard.press('Escape');
  await item.getByRole('button', { name: /繼續/ }).click();
  await expect(page).toHaveURL(/\/capture$/);

  await page.goto('./#/');
  await page.getByRole('button', { name: '快速記帳' }).click();
  const form = page.getByRole('dialog', { name: '快速記帳' });
  await form.getByLabel('支出名稱').fill('停車');
  await form.getByLabel('金額').fill('100');
  await form.getByLabel('誰先付？').selectOption({ label: 'R (R)' });
  for (const person of ['J', 'C']) await form.getByRole('button', { name: person, exact: true }).click();
  await form.getByRole('button', { name: '儲存並結算' }).click();
  await expect(page.getByRole('heading', { name: '2 筆待付款' })).toBeVisible();
  await expect(page.getByText('NT$50', { exact: true }).first()).toBeVisible();
  await page.getByText('更多匯出').click();
  const csv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect(readFileSync(await (await csv).path(), 'utf8')).toMatch(/^\uFEFFreceipt,/); // Excel needs the mark to read Chinese
  await page.getByRole('button', { name: '標記 J → R 已轉帳' }).click();
  await expect(page.getByRole('heading', { name: '1 筆待付款' })).toBeVisible();
  await expect(page.getByRole('button', { name: /標記.*已轉帳/ }).first()).toHaveAccessibleName('標記 C → R 已轉帳');
  await page.goto('./#/');
  const expense = page.getByRole('listitem').filter({ hasText: '停車' });
  await expect(expense).toContainText(/C → R.*J → R/);
  await expense.getByRole('button').first().click();
  await page.getByRole('button', { name: '標記 C → R 已轉帳' }).click();
  await expect(page.getByRole('heading', { name: '已全數付清' })).toBeVisible();
  await page.goto('./#/');
  await expect(page.getByRole('listitem').filter({ hasText: '停車' }).getByText('已全數付清')).toBeVisible();
});

test('settlement blockers focus the missing amount, then its assignment', async ({ page }) => {
  await seedPeopleAndSession(page);
  const tripUrl = page.url();
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await page.getByRole('button', { name: '新增品項' }).click();
  const description = page.getByLabel('品名');
  await description.fill('測試品項');
  await description.blur();
  await expect(page.getByRole('button', { name: /測試品項.*金額未知/ })).toBeVisible();
  await page.goto(`${tripUrl}/settle`);
  await page.getByRole('button', { name: '前往', exact: true }).click();
  const amount = page.getByLabel('金額', { exact: true });
  await expect(amount).toBeFocused();
  await amount.fill('60');
  await amount.blur();
  await expect(page.getByText('NT$60', { exact: true }).first()).toBeVisible();
  await page.goto(`${tripUrl}/settle`);
  await page.getByRole('listitem').filter({ hasText: /未分配/ }).getByRole('button', { name: '前往' }).click();
  await expect(page.locator('[id^="fix-assignment:"]').getByRole('button', { name: 'R', exact: true })).toBeFocused();
});

test('assign: quantity splits, saved rules, and undoing a bulk assignment', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await addLine(page, '瓶裝飲料', '60');
  const receiptUrl = page.url();
  await page.getByLabel('數量', { exact: true }).fill('6');
  await page.getByLabel('數量', { exact: true }).blur();
  await page.getByLabel('商品編號', { exact: true }).fill('1234');
  await page.getByLabel('商品編號', { exact: true }).blur();
  await addLine(page, '水果', '40');
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R', exact: true }).click();
  await page.getByRole('button', { name: '分配品項' }).last().click();
  const drinks = page.locator('section').filter({ has: page.getByText('瓶裝飲料', { exact: true }) }).last();
  await drinks.getByRole('button', { name: '自訂比例' }).click();
  let custom = page.getByRole('dialog', { name: /自訂比例/ });
  await custom.getByRole('tab', { name: '按件數' }).click();
  await custom.getByRole('textbox', { name: 'R' }).fill('2');
  await custom.getByRole('textbox', { name: 'J' }).fill('4');
  await custom.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(drinks).toContainText('J × 4 件');
  await drinks.getByRole('button', { name: '自訂比例' }).click();
  custom = page.getByRole('dialog', { name: /自訂比例/ });
  await expect(custom.getByRole('textbox', { name: 'J' })).toHaveValue('4');
  await custom.getByRole('tab', { name: '份數' }).click();
  await custom.getByRole('textbox', { name: 'J' }).fill('1');
  await custom.getByRole('button', { name: /儲存供下次使用/ }).click();
  await expect(custom.getByRole('status')).toContainText('規則已儲存');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '多選' }).click();
  await page.getByRole('checkbox', { name: '瓶裝飲料' }).check();
  await page.getByRole('checkbox', { name: '水果' }).check();
  await page.getByRole('button', { name: 'R', exact: true }).last().click();
  await page.getByRole('button', { name: '套用', exact: true }).click();
  await expect(page.getByText('已變更 2 筆分配')).toBeVisible();
  await page.getByRole('button', { name: '復原', exact: true }).click();
  await expect(drinks).toContainText('J × 4 件');

  const assignUrl = page.url();
  await page.goto(receiptUrl);
  await page.getByRole('button', { name: /瓶裝飲料/ }).first().click();
  const quantity = page.getByLabel('數量', { exact: true });
  await quantity.fill('5');
  await quantity.blur();
  await expect(quantity).toHaveValue('5');
  await page.goto(assignUrl);
  await page.getByLabel('篩選品項').selectOption('unassigned');
  await expect(page.getByText('已分配 0 / 2 項')).toBeVisible();
  await expect(drinks).toContainText('請修正此品項的分配方式');
  await page.getByRole('button', { name: '分配合計', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('合計不含無效分配');
  await page.keyboard.press('Escape');
  await page.goto('./#/settings');
  await expect(page.getByRole('heading', { name: '已儲存的品項規則' })).toBeVisible();
  await expect(page.getByRole('button', { name: '移除品項 1234 的規則' })).toBeVisible();
});

test('capture: rotate, crop, and replace a pending photo in place', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.goto(`${page.url()}/capture`);
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 96;
    canvas.getContext('2d')!.fillRect(4, 4, 60, 20);
    return canvas.toDataURL('image/jpeg').split(',')[1]!;
  });
  await page.getByLabel('選擇照片', { exact: true }).setInputFiles({ name: 'pending.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64') });
  await page.getByRole('button', { name: '取消辨識' }).click();
  const thumbnail = page.getByRole('img', { name: '1', exact: true });
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 160);
  await page.getByRole('button', { name: '編輯照片 1' }).click();
  const editor = page.getByRole('dialog', { name: '編輯照片' });
  await editor.getByRole('button', { name: '旋轉 90°' }).click();
  await editor.getByRole('button', { name: '裁切邊緣' }).click();
  await editor.getByRole('slider', { name: /左側/ }).fill('25');
  await editor.getByRole('button', { name: '儲存照片編輯' }).click();
  await expect(editor).toHaveCount(0);
  await expect(thumbnail).toHaveJSProperty('naturalWidth', 72);
  await expect(thumbnail).toHaveJSProperty('naturalHeight', 160);
  await page.getByRole('button', { name: '編輯照片 1' }).click();
  await editor.locator('label', { hasText: '選擇替換照片' }).locator('input').setInputFiles(receiptImage);
  await expect(editor).toHaveCount(0);
  await expect(thumbnail).not.toHaveJSProperty('naturalWidth', 72);
  await expect(page.getByRole('button', { name: /編輯照片/ })).toHaveCount(1);
});

async function failNextTripSave(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'sessions') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Disk full', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
}

test('trip details: retry a failed save inside the modal and show the saved name', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '分帳資訊' }).click();
  const details = page.getByRole('dialog', { name: '分帳資訊' });
  const name = details.getByLabel('名稱');
  await failNextTripSave(page);
  await name.fill('  Parking  ');
  await name.blur();
  await expect(details.getByRole('alert')).toContainText('裝置儲存空間已滿');
  await expect(name).toHaveValue('  Parking  ');
  await details.getByRole('button', { name: '重新儲存' }).click();
  await expect(details.getByRole('alert')).toHaveCount(0);
  await expect(name).toHaveValue('Parking');
  await details.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Parking', exact: true })).toBeVisible();
});

test('receipt amount: keep a failed draft and show the saved sign after retry', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await page.getByRole('button', { name: '新增品項' }).click();
  await page.getByLabel('類別').selectOption('coupon');
  const amount = page.getByLabel('金額', { exact: true });
  await failNextTripSave(page);
  await amount.fill('20');
  await amount.blur();
  await expect(page.getByRole('alert')).toContainText('裝置儲存空間已滿');
  await expect(amount).toHaveValue('20');

  await page.getByRole('button', { name: '重新儲存' }).click();
  await expect(amount).toHaveValue('-20');
  await expect(page.getByRole('alert')).toHaveCount(0);

  await amount.fill('30');
  await amount.blur();
  await expect(amount).toHaveValue('-30');

  // A coupon on its own is a credit: fixed amounts cannot split it, so they are not offered.
  await page.goto(page.url().replace(/\/r\/.*/, '/assign'));
  await page.getByRole('button', { name: '自訂比例' }).click();
  const split = page.getByRole('dialog');
  await expect(split.getByRole('tab')).toHaveCount(2);
  await expect(split.getByRole('tab', { name: '固定金額' })).toHaveCount(0);
});

test('receipt: Back saves the amount being typed, a full-width quantity counts, and a failed delete stays', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await expect(page).toHaveURL(/\/r\//);
  const receiptUrl = page.url();
  await addLine(page, '鮮奶', '100');
  await expect(page.getByRole('button', { name: /鮮奶.*NT\$100/ })).toBeVisible(); // saved
  await page.getByLabel('金額', { exact: true }).fill('250');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'E2E trip' })).toBeVisible();
  await expect(page.getByTestId('session-total')).toContainText('NT$250');

  await page.goto(receiptUrl);
  await page.getByRole('button', { name: /鮮奶/ }).click();
  const quantity = page.getByLabel('數量');
  await quantity.fill('２');
  await quantity.blur();
  await expect(quantity).toHaveValue('2');
  await quantity.fill('two');
  await quantity.blur();
  await expect(quantity).toHaveValue('2');

  await failNextTripSave(page);
  await page.getByRole('button', { name: '刪除', exact: true }).last().click();
  await page.getByRole('dialog', { name: '確認' }).getByRole('button', { name: '確認' }).click();
  await expect(page.getByRole('alert')).toContainText('裝置儲存空間已滿');
  expect(page.url()).toBe(receiptUrl);
});

test('a session that cannot be saved says so, and a message shows above an open sheet', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.goto('./#/new');
  await page.getByRole('button', { name: 'R', exact: true }).click();
  await failNextTripSave(page);
  await page.getByRole('button', { name: '建立' }).click();
  const message = page.getByText('裝置儲存空間已滿');
  await expect(message).toBeVisible();
  await page.getByRole('button', { name: '建立' }).click();
  await expect(page).toHaveURL(/#\/s\//);
  await expect(message).toHaveCount(0);

  await page.evaluate(() => {
    IDBObjectStore.prototype.delete = () => {
      throw new DOMException('Disk full', 'QuotaExceededError');
    };
  });
  await page.goto('./#/people');
  await page.getByRole('listitem').filter({ hasText: 'C' }).getByRole('button', { name: '編輯' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '刪除' }).click();
  await page.getByRole('dialog', { name: '確認' }).getByRole('button', { name: '確認' }).click();
  await expect(message).toBeVisible();
  await expect(page.locator('[popover]:popover-open')).toContainText('裝置儲存空間已滿'); // in the top layer, over the sheet
});

test('first session keeps the name and date while adding a person inline', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: /新增分帳/ }).click();
  await page.getByLabel('名稱').fill('Lunch');
  await page.getByLabel('日期').fill('2026-11-08');
  await page.getByRole('button', { name: '新增成員' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('名稱').fill('Mei');
  await dialog.getByLabel('代號').fill('M');
  await dialog.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByRole('button', { name: 'Mei' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('名稱')).toHaveValue('Lunch');
  await expect(page.getByLabel('日期')).toHaveValue('2026-11-08');
  await page.getByRole('button', { name: '建立' }).click();
  await expect(page.getByRole('heading', { name: 'Lunch' })).toBeVisible();
});

test('returning from receipt details restores the trip scroll position', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.setViewportSize({ width: 375, height: 480 });
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await page.locator('summary').filter({ hasText: '收據資訊' }).click();
  await page.getByLabel('日期').fill('2026-11-07');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('2026-11-07');
  await page.getByRole('button', { name: '返回' }).click();
  const receipt = page.getByRole('button', { name: /^1\. 手動/ });
  await expect(receipt).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 150));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(150);
  await receipt.click();
  await expect(page.locator('summary').filter({ hasText: '收據資訊' })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(receipt).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(150);
});

test('English small-screen totals, transfer-only sharing and cancellation', async ({ page }) => {
  await seedPeopleAndSession(page);
  await page.getByRole('button', { name: '手動新增收據' }).click();
  await addLine(page, 'Lunch', '281');
  await page.getByLabel('收據總金額').fill('281');
  await page.getByLabel('收據總金額').blur();
  await page.getByRole('radiogroup', { name: '付款人' }).getByRole('button', { name: 'R' }).click();
  await page.getByRole('button', { name: '分配品項' }).last().click();
  await page.getByRole('heading', { name: '分配', exact: true }).waitFor();
  await page.addInitScript(() => {
    localStorage.setItem('lang', 'en');
    let cancelled = true;
    Object.defineProperty(navigator, 'share', { value: async () => {
      const cause = cancelled ? 'AbortError' : 'NotAllowedError';
      cancelled = false;
      throw new DOMException('Test', cause);
    } });
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByText('1 line', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'J', exact: true }).click();
  await page.getByRole('button', { name: 'Totals', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('NT$281');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settle', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1 payment due' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('tab', { name: 'Transfers only' }).click();
  await expect(page.locator('pre')).not.toContainText('Lunch');
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await share.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await share.click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Sharing failed');
});

test('new session keeps active selections when another tab archives the default member', async ({ page, context }) => {
  await seedPeopleAndSession(page);
  await page.goto('./#/new');
  await page.getByLabel('名稱').fill('Draft trip');
  for (const name of ['R', 'J']) await page.getByRole('button', { name, exact: true }).click();
  await page.getByLabel('預設成員').selectOption({ label: 'R' });

  const other = await context.newPage();
  await other.goto('./#/people');
  const person = other.getByRole('listitem').filter({ has: other.getByText('R', { exact: true }) }).first();
  await person.getByRole('button', { name: '編輯' }).click();
  await other.getByRole('dialog').getByRole('button', { name: '刪除' }).click();
  await other.getByRole('button', { name: '確認', exact: true }).click();
  await expect(person).toContainText('已封存');
  await other.close();

  await expect(page.getByRole('button', { name: 'R', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('預設成員')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'J', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '建立' }).click();
  await expect(page.getByRole('heading', { name: 'Draft trip' })).toBeVisible();
});
