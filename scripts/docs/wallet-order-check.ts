/**
 * npm run test:wallet-order [-- --chrome <path>] [--data-dir <dir>]
 *
 * Arranging wallets by drag and drop, in a real browser, against a throwaway
 * copy of the app (its own empty database, deleted afterwards — see stack.ts):
 * - dragging a card by its handle and dropping it before or after another
 *   card, with the mouse (Arabic RTL and English LTR, several columns) and with
 *   a finger (phone, one column); the drop bar shows on the side it will land,
 *   a floating copy follows the pointer, Escape cancels;
 * - the cards keep their size and the page never scrolls sideways;
 * - "حفظ الترتيب" saves the order on the server: it survives a refresh and
 *   signing in again on another device, and the API lists wallets in it;
 * - a new wallet goes at the end, a deleted one leaves the order;
 * - no balance or opening balance changes; no script error.
 * Exits with 1 and lists every failed check.
 */
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { dropWallet } from '../../packages/shared/src';
import { type Stack, launchBrowser, startStack } from './stack';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) passed++;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

let base = '';
let browser!: Browser;
const PASSWORD = 'wallet-order-pass-1';
const email = `wallet.order.${Date.now()}@example.com`;

type Lang = 'ar' | 'en';
async function context(lang: Lang, width: number, height: number, touch = false): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 });
  // The first visit's language; once signed in, the account's language applies (see syncAccountLocale).
  await ctx.addInitScript((l) => localStorage.getItem('pfm.language') ?? localStorage.setItem('pfm.language', l), lang);
  return ctx;
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    },
    { method, path, body },
  );
  if (res.status >= 400) throw new Error(`${method} ${path} answered ${res.status}: ${res.text.slice(0, 300)}`);
  const json = res.text ? JSON.parse(res.text) : null;
  return (json && typeof json === 'object' && 'data' in json ? json.data : json) as T;
}

interface ApiWallet {
  id: number;
  name: string;
  status: string;
  openingBalance: string;
  balance: { balance: string };
}
const wallets = (page: Page) => api<ApiWallet[]>(page, 'GET', '/api/wallets');
const money = (list: ApiWallet[]) => JSON.stringify(list.map((w) => [w.id, w.openingBalance, w.balance.balance]).sort((a, b) => Number(a[0]) - Number(b[0])));

const reorderIds = (page: Page) => page.locator('ol[data-reorder] > li').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.walletId)));
const cardIds = (page: Page) => page.locator('button[data-wallet-id]').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.walletId)));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const sizes = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return `${Math.round(r.width)}x${Math.round(r.height)}`;
  }));

async function openWallets(page: Page) {
  await page.goto(`${base}/wallets`, { waitUntil: 'load' });
  await page.locator('button[data-wallet-id]').first().waitFor({ timeout: 30_000 });
  await dismissDialogs(page);
}
/** A welcome or level-up dialog can open over the page for a new account, a moment after it loads. */
async function dismissDialogs(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(800);
  for (let i = 0; i < 6 && (await page.getByRole('dialog').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
}
async function startReorder(page: Page, lang: Lang) {
  await dismissDialogs(page);
  await page.getByRole('button', { name: lang === 'ar' ? 'ترتيب المحافظ' : 'Arrange wallets' }).click();
  await page.locator('ol[data-reorder] > li').first().waitFor();
}
async function save(page: Page, lang: Lang) {
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/wallets/order') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: lang === 'ar' ? 'حفظ الترتيب' : 'Save order' }).click();
  const res = await saved;
  check(`${lang}: saving the order succeeds`, res.ok(), `HTTP ${res.status()}`);
  await page.locator('ol[data-reorder]').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
}

/** A point on the target card: near its start or end edge (several columns), or its top or bottom (one column). */
async function dropPoint(page: Page, target: number, side: 'before' | 'after') {
  return page.evaluate(
    ({ target, side }) => {
      const grid = document.querySelector<HTMLElement>('ol[data-reorder]')!;
      const card = grid.querySelector<HTMLElement>(`li[data-wallet-id="${target}"]`)!;
      card.scrollIntoView({ block: 'center' });
      const r = card.getBoundingClientRect();
      const style = getComputedStyle(grid);
      const columns = style.gridTemplateColumns.split(' ').filter(Boolean).length;
      if (columns <= 1) return { x: r.left + r.width / 2, y: side === 'before' ? r.top + r.height * 0.25 : r.top + r.height * 0.75 };
      const startX = style.direction === 'rtl' ? r.right - r.width * 0.2 : r.left + r.width * 0.2;
      const endX = style.direction === 'rtl' ? r.left + r.width * 0.2 : r.right - r.width * 0.2;
      return { x: side === 'before' ? startX : endX, y: r.top + r.height / 2 };
    },
    { target, side },
  );
}
async function handleCentre(page: Page, id: number) {
  const box = (await page.locator(`#wallet-handle-${id}`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drags wallet `id` with the mouse onto `target`, checks what shows mid-drag, and drops it (or cancels with Escape). */
async function mouseDrag(page: Page, label: string, id: number, target: number, side: 'before' | 'after', cancel = false) {
  await page.locator(`#wallet-handle-${id}`).scrollIntoViewIfNeeded();
  const from = await handleCentre(page, id);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const to = await dropPoint(page, target, side);
  const start = await handleCentre(page, id);
  await page.mouse.move(start.x + 4, start.y + 4, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  // Settle on the target where it is now (dragging near the screen's edge scrolls the page; input is handled a frame later).
  await page.waitForTimeout(200);
  const end = await dropPoint(page, target, side);
  await page.mouse.move(end.x, end.y, { steps: 3 });
  // Pointer moves render on the next frame.
  await page.waitForTimeout(100);
  const shown = await page.locator(`li[data-wallet-id="${target}"]`).getAttribute('data-drop');
  check(`${label}: the drop bar shows ${side} the target`, shown === side, `shows ${shown}`);
  const copy = await page.locator('[data-drag-preview]').boundingBox();
  check(`${label}: a copy of the card follows the pointer`, !!copy && end.x >= copy.x && end.x <= copy.x + copy.width && end.y >= copy.y && end.y <= copy.y + copy.height, JSON.stringify({ copy, end }));
  check(`${label}: no other card shows a drop bar`, (await page.locator('li[data-drop]').count()) === 1);
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(150);
  check(`${label}: the drop bar and the copy go away`, (await page.locator('li[data-drop]').count()) === 0 && (await page.locator('[data-drag-preview]').count()) === 0);
}

/** The same with a finger, through the browser's touch input (as a phone sends it). */
async function touchDrag(page: Page, label: string, id: number, target: number, side: 'before' | 'after') {
  const cdp = await page.context().newCDPSession(page);
  await page.locator(`#wallet-handle-${id}`).scrollIntoViewIfNeeded();
  const from = await handleCentre(page, id);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] });
  await touch('touchStart', from);
  const to = await dropPoint(page, target, side);
  // The page may have scrolled the target into view: move from where the handle is now.
  const now = await handleCentre(page, id);
  for (let i = 1; i <= 12; i++) await touch('touchMove', { x: now.x + ((to.x - now.x) * i) / 12, y: now.y + ((to.y - now.y) * i) / 12 });
  // Settle on the target where it is now (dragging near the screen's edge scrolls the page; input is handled a frame later).
  await page.waitForTimeout(200);
  const end = await dropPoint(page, target, side);
  for (let i = 1; i <= 3; i++) await touch('touchMove', { x: to.x + ((end.x - to.x) * i) / 3, y: to.y + ((end.y - to.y) * i) / 3 });
  // Pointer moves render on the next frame.
  await page.waitForTimeout(100);
  const shown = await page.locator(`li[data-wallet-id="${target}"]`).getAttribute('data-drop');
  check(`${label}: the drop bar shows ${side} the target`, shown === side, `shows ${shown}`);
  const copy = await page.locator('[data-drag-preview]').boundingBox();
  check(`${label}: a copy of the card follows the finger`, !!copy && end.x >= copy.x && end.x <= copy.x + copy.width && end.y >= copy.y && end.y <= copy.y + copy.height, JSON.stringify({ copy, end }));
  await touch('touchEnd');
  await page.waitForTimeout(150);
  await cdp.detach();
}

async function signUp(page: Page, lang: Lang) {
  await page.goto(`${base}/login`, { waitUntil: 'load' });
  await page.evaluate(
    async ({ email, pass, lang }) => {
      const res = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, phone: '0108' + String(Date.now()).slice(-7), password: pass, confirmPassword: pass, language: lang }) });
      if (!res.ok) throw new Error(`register ${res.status}`);
      await fetch('/api/onboarding/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    },
    { email, pass: PASSWORD, lang },
  );
}

async function signIn(page: Page) {
  await page.goto(`${base}/login`, { waitUntil: 'load' });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL((u) => u.pathname !== '/login', { timeout: 30_000 });
}

// ---------------------------------------------------------------- desktop, mouse

async function desktop() {
  const ctx = await context('ar', 1440, 1000);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signUp(page, 'ar');
  const today = new Date().toISOString().slice(0, 10);
  for (const [name, type, openingBalance] of [['البنك', 'bank', '1500.00'], ['محفظة الطوارئ', 'cash', '250.75']] as const)
    await api(page, 'POST', '/api/wallets', { name, type, openingBalance, openingDate: today });
  const before = await wallets(page);
  check('the account has six wallets to arrange', before.length === 6, `${before.length}`);

  await openWallets(page);
  const cardSizes = await sizes(page, 'button[data-wallet-id]');
  check('every card is the same size', new Set(cardSizes).size === 1, cardSizes.join(', '));
  await startReorder(page, 'ar');
  check('reorder mode keeps the card width', (await sizes(page, 'ol[data-reorder] > li')).every((s) => s.split('x')[0] === cardSizes[0]!.split('x')[0]));
  let order = await reorderIds(page);
  check('reorder mode starts from the saved order', same(order, before.map((w) => w.id)), `${order} vs ${before.map((w) => w.id)}`);

  // RTL, several columns: before = the right-hand side of a card.
  const cases: [number, number, 'before' | 'after'][] = [
    [0, 3, 'after'],
    [5, 0, 'before'],
    [2, 4, 'before'],
    [1, 5, 'after'],
    [4, 1, 'after'],
  ];
  for (const [a, b, side] of cases) {
    const id = order[a]!;
    const target = order[b]!;
    const expected = dropWallet(order, id, target, side);
    await mouseDrag(page, `ar mouse: card ${a + 1} ${side} card ${b + 1}`, id, target, side);
    const now = await reorderIds(page);
    check(`ar mouse: card ${a + 1} lands ${side} card ${b + 1}, the others shifting`, same(now, expected), `${now} vs ${expected}`);
    order = now;
  }
  await mouseDrag(page, 'ar mouse: Escape', order[0]!, order[2]!, 'after', true);
  check('Escape cancels the drag', same(await reorderIds(page), order));
  // Dropping a card onto itself or back where it was changes nothing.
  await page.mouse.move(0, 0);
  const lis = await sizes(page, 'ol[data-reorder] > li');
  check('dragging never resizes the cards', new Set(lis).size === 1, lis.join(', '));
  check('no sideways scroll in reorder mode (desktop)', (await overflow(page)) <= 0);

  await save(page, 'ar');
  check('the cards show in the new order after saving', same(await cardIds(page), order));
  check('the API keeps the new order', same((await api<{ mode: string; ids: number[] }>(page, 'GET', '/api/wallets/order')).ids.slice(0, order.length), order));
  check('wallet lists everywhere follow the order', same((await wallets(page)).map((w) => w.id), order));
  await page.reload({ waitUntil: 'load' });
  await page.locator('button[data-wallet-id]').first().waitFor();
  check('the order survives a refresh', same(await cardIds(page), order), `${await cardIds(page)} vs ${order}`);

  // A new wallet goes at the end; a deleted one leaves the order.
  const added = await api<{ id: number }>(page, 'POST', '/api/wallets', { name: 'محفظة جديدة', type: 'cash', openingDate: today });
  await openWallets(page);
  const withNew = await cardIds(page);
  check('a new wallet goes at the end of the order', same(withNew, [...order, added.id]), `${withNew}`);
  const gone = order.find((id) => before.find((w) => w.id === id)?.openingBalance === '0.00')!;
  await api(page, 'DELETE', `/api/wallets/${gone}`);
  await openWallets(page);
  order = [...order.filter((id) => id !== gone), added.id];
  check('a deleted wallet leaves the order, the rest keeping theirs', same(await cardIds(page), order), `${await cardIds(page)} vs ${order}`);
  const saved = await api<{ ids: number[] }>(page, 'GET', '/api/wallets/order');
  check('the saved order never names a deleted wallet', !saved.ids.includes(gone));

  const after = (await wallets(page)).filter((w) => w.id !== added.id);
  check('no balance or opening balance changed', money(after) === money(before.filter((w) => w.id !== gone)), `${money(after)} vs ${money(before)}`);
  check('no script error (ar desktop)', errors.length === 0, errors.join(' | '));
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await ctx.close();
  return order;
}

// ---------------------------------------------------------------- another device: a phone, by touch

async function phone(expected: number[]) {
  const ctx = await context('ar', 390, 844, true);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  const before = await wallets(page);
  await openWallets(page);
  check('signed in on another device, the cards are in the saved order', same(await cardIds(page), expected), `${await cardIds(page)} vs ${expected}`);
  await startReorder(page, 'ar');
  check('the phone shows one column', (await page.locator('ol[data-reorder]').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length)) === 1);
  let order = await reorderIds(page);
  for (const [a, b, side] of [
    [0, 2, 'after'],
    [5, 1, 'before'],
    [3, 0, 'before'],
  ] as [number, number, 'before' | 'after'][]) {
    const expectedNow = dropWallet(order, order[a]!, order[b]!, side);
    await touchDrag(page, `phone touch: card ${a + 1} ${side} card ${b + 1}`, order[a]!, order[b]!, side);
    const now = await reorderIds(page);
    check(`phone touch: card ${a + 1} lands ${side} card ${b + 1}`, same(now, expectedNow), `${now} vs ${expectedNow}`);
    order = now;
  }
  check('no sideways scroll in reorder mode (phone)', (await overflow(page)) <= 0);
  await save(page, 'ar');
  await page.reload({ waitUntil: 'load' });
  await page.locator('button[data-wallet-id]').first().waitFor();
  check('the phone’s new order survives a refresh', same(await cardIds(page), order));
  check('no balance changed (phone)', money(await wallets(page)) === money(before));
  check('no script error (phone)', errors.length === 0, errors.join(' | '));
  await ctx.close();
  return order;
}

// ---------------------------------------------------------------- English, LTR

async function english(saved: number[]) {
  // Signed in as the Arabic account, then switched to English, as the settings page does (the page then reloads in English).
  const ctx = await context('ar', 1024, 900);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await api(page, 'PATCH', '/api/settings', { language: 'en' });
  await page.evaluate(() => localStorage.setItem('pfm.language', 'en'));
  await openWallets(page);
  check('en: the cards are in the saved order', same(await cardIds(page), saved), `${await cardIds(page)} vs ${saved}`);
  await startReorder(page, 'en');
  check('en: the page is left-to-right', (await page.locator('ol[data-reorder]').evaluate((e) => getComputedStyle(e).direction)) === 'ltr');
  let order = await reorderIds(page);
  for (const [a, b, side] of [
    [0, 1, 'after'],
    [4, 0, 'before'],
    [1, 3, 'before'],
  ] as [number, number, 'before' | 'after'][]) {
    const expected = dropWallet(order, order[a]!, order[b]!, side);
    await mouseDrag(page, `en mouse: card ${a + 1} ${side} card ${b + 1}`, order[a]!, order[b]!, side);
    const now = await reorderIds(page);
    check(`en mouse: card ${a + 1} lands ${side} card ${b + 1}`, same(now, expected), `${now} vs ${expected}`);
    order = now;
  }
  // Cancel leaves the saved order as it was.
  await page.getByRole('button', { name: 'Cancel' }).click();
  check('en: “Cancel” keeps the saved order', same(await cardIds(page), saved));
  check('no sideways scroll (tablet width)', (await overflow(page)) <= 0);
  check('no script error (en)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ---------------------------------------------------------------- run

let stack: Stack | undefined;
try {
  stack = await startStack({ apiPort: Number(arg('--api-port') ?? 4283), webPort: Number(arg('--web-port') ?? 5283), dataDir: arg('--data-dir'), label: 'wallet-order' });
  base = stack.base;
  browser = await launchBrowser(arg('--chrome'));
  const order = await desktop();
  await english(await phone(order));
} catch (e) {
  failures.push(`the check stopped: ${(e as Error).stack ?? e}`);
} finally {
  await browser?.close().catch(() => undefined);
  await stack?.stop();
}
console.log(`${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);
