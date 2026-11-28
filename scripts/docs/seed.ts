/**
 * The demo account the guide's screenshots are taken from. Every name and
 * amount is invented; dates are relative to today so the screens look
 * current. The same records are created for the Arabic and the English
 * account (names in each language). Each request goes through the real API
 * (same validation as the app); a failed step is reported, never hidden.
 */
import { FIRST_USE_HINTS } from '@pfm/shared';
import type { Page } from 'playwright-core';
import type { Lang } from './lib';

export interface DemoIds {
  card?: number;
  plan?: number;
  portfolio?: number;
  asset?: number;
  /** An off-plan apartment bought in installments (its payment plan). */
  property?: number;
  /** A Time Share with its yearly maintenance. */
  timeshare?: number;
  client?: number;
  project?: number;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysFromToday = (n: number) => {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
/** Day `day` of the month `monthOffset` months from now (clamped to today for the current month). */
const monthDay = (monthOffset: number, day: number) => {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + monthOffset);
  d.setUTCDate(Math.min(day, 28));
  const today = daysFromToday(0);
  return iso(d) > today ? today : iso(d);
};
/** The 1st of next month: a start date that is ahead in every time zone (monthDay keeps dates to today, in UTC). */
const nextMonthStart = () => {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return iso(d);
};

const N = {
  ar: {
    bank: 'البنك الأهلي',
    savings: 'حساب التوفير',
    lender: 'خالد منصور',
    borrower: 'أحمد سمير',
    association: 'جمعية العائلة',
    card: 'بطاقة السفر',
    cardIssuer: 'بنك مصر',
    cardNick: 'الرحلات',
    tv: 'شاشة تلفزيون',
    groceries: 'سوبر ماركت',
    restaurant: 'عشاء مع الأصدقاء',
    fuel: 'بنزين',
    pharmacy: 'صيدلية',
    internet: 'باقة الإنترنت',
    coffee: 'قهوة الصباح',
    water: 'مياه وعصائر',
    rent: 'إيجار الشقة',
    certificate: 'شهادة البنك الأهلي',
    flat: 'شقة التجمع',
    offPlan: 'شقة العاصمة الإدارية',
    developer: 'شركة مطور عقاري',
    car: 'سيارة العائلة',
    shop: 'حصة في محل بقالة',
    wedding: 'زواج أحمد وسارة',
    weddingNote: 'الفرح في الربيع',
    lifeCar: 'سيارة جديدة للعائلة',
    venue: 'قاعة الفرح',
    jewelry: 'الشبكة',
    furniture: 'الأثاث والأجهزة',
    honeymoon: 'شهر العسل',
    cashPlan: 'شراء نقدي',
    loanPlan: 'مقدم وتقسيط 24 شهراً',
    laterPlan: 'تأجيل 6 شهور',
    portfolio: 'محفظة البورصة',
    stockA: 'البنك التجاري الدولي',
    stockB: 'طلعت مصطفى',
    stockC: 'أبوقير للأسمدة',
    stockD: 'فوري',
    cloud: 'سحابة الطوارئ',
    client: 'شركة النور للتجارة',
    project: 'موقع المتجر الإلكتروني',
    salaryNote: 'راتب الشهر',
    freelanceNote: 'دفعة تصميم',
    dollars: 'حساب الدولار',
    rateNotes: 'أسعار البنك الأهلي',
    dollarsNote: 'دولارات للسفر',
  },
  en: {
    bank: 'National Bank',
    savings: 'Savings account',
    lender: 'Khaled Mansour',
    borrower: 'Ahmed Samir',
    association: 'Family association',
    card: 'Travel card',
    cardIssuer: 'Banque Misr',
    cardNick: 'Trips',
    tv: 'TV screen',
    groceries: 'Supermarket',
    restaurant: 'Dinner with friends',
    fuel: 'Fuel',
    pharmacy: 'Pharmacy',
    internet: 'Internet bundle',
    coffee: 'Morning coffee',
    water: 'Water and juice',
    rent: 'Apartment rent',
    certificate: 'National Bank certificate',
    flat: 'New Cairo apartment',
    offPlan: 'New Capital apartment',
    developer: 'A property developer',
    car: 'Family car',
    shop: 'Share in a grocery shop',
    wedding: 'Ahmed and Sara’s wedding',
    weddingNote: 'The wedding is in spring',
    lifeCar: 'A new family car',
    venue: 'Wedding venue',
    jewelry: 'Engagement jewelry',
    furniture: 'Furniture and appliances',
    honeymoon: 'Honeymoon',
    cashPlan: 'Cash purchase',
    loanPlan: 'Down payment, 24 installments',
    laterPlan: 'Postpone 6 months',
    portfolio: 'EGX portfolio',
    stockA: 'Commercial International Bank',
    stockB: 'Talaat Moustafa',
    stockC: 'Abou Kir Fertilizers',
    stockD: 'Fawry',
    cloud: 'Emergency cloud',
    client: 'Al Nour Trading',
    project: 'Online store website',
    salaryNote: 'Monthly salary',
    freelanceNote: 'Design payment',
    dollars: 'Dollar account',
    rateNotes: 'National Bank rates',
    dollarsNote: 'Dollars for the trip',
  },
} as const;

/** `pro`: a second demo account with a Pro trial and life events (the Pro-only screens); the main one stays Free. */
export async function seedDemo(page: Page, lang: Lang, password: string, { pro = false }: { pro?: boolean } = {}): Promise<{ ids: DemoIds; problems: string[] }> {
  const n = N[lang];
  const problems: string[] = [];
  const ids: DemoIds = {};
  const api = async <T = { id: number }>(method: string, url: string, body?: unknown): Promise<T | undefined> => {
    const r = await page.evaluate(
      async ({ method, url, body }) => {
        const res = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await res.text();
        return { status: res.status, text };
      },
      { method, url, body },
    );
    if (r.status >= 400) {
      problems.push(`${method} ${url} → ${r.status} ${r.text.slice(0, 160)}`);
      return undefined;
    }
    return r.text ? (JSON.parse(r.text).data as T) : undefined;
  };

  await api('POST', '/api/auth/register', {
    email: `guide.demo${pro ? '.pro' : ''}.${lang}@example.com`,
    phone: pro ? (lang === 'ar' ? '01000000303' : '01000000404') : lang === 'ar' ? '01000000101' : '01000000202',
    password,
    confirmPassword: password,
    language: lang,
  });
  await api('PUT', '/api/onboarding', { step: 2, profile: { fullName: lang === 'ar' ? 'سارة محمود' : 'Sara Mahmoud', displayName: lang === 'ar' ? 'سارة' : 'Sara', country: 'EG' } });
  await api('POST', '/api/onboarding/complete', {});
  // A returning user's view: the one-time first-use hints have already been shown, so screenshots never carry them.
  for (const hintSeen of FIRST_USE_HINTS) await api('PATCH', '/api/getting-started', { hintSeen });

  const wallets = (await api<{ id: number; name: string; type: string }[]>('GET', '/api/wallets')) ?? [];
  const cash = wallets.find((w) => w.type === 'cash')?.id;
  const bank = (await api('POST', '/api/wallets', { name: n.bank, type: 'bank', openingBalance: '85000', openingDate: daysFromToday(-900) }))?.id;
  const savings = (await api('POST', '/api/wallets', { name: n.savings, type: 'bank', openingBalance: '40000', openingDate: daysFromToday(-900), isSavings: true }))?.id;
  if (cash) await api('PATCH', `/api/wallets/${cash}`, { openingBalance: '4500', openingDate: daysFromToday(-900) });

  // A dollar account, the bank's dollar rates (an older one and the current one) and one conversion at the current
  // selling rate (9,764 ÷ 48.82 = 200.00): the multi-currency screens (exchange rates, per-currency totals).
  const dollars = (await api('POST', '/api/wallets', { name: n.dollars, type: 'bank', currency: 'USD', openingBalance: '1200', openingDate: daysFromToday(-900) }))?.id;
  await api('POST', '/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: daysFromToday(-40), buyRate: '48.35', sellRate: '48.55', midRate: '48.45', notes: n.rateNotes });
  const rate = await api('POST', '/api/exchange-rates', { baseCurrency: 'USD', quoteCurrency: 'EGP', effectiveDate: daysFromToday(-5), buyRate: '48.62', sellRate: '48.82', midRate: '48.72', notes: n.rateNotes });
  if (bank && dollars && rate) {
    await api('POST', '/api/transfers', { date: daysFromToday(-3), amount: '9764', fromWalletId: bank, toWalletId: dollars, exchangeRateId: rate.id, rateSide: 'sell', exchangeRate: '48.82', notes: n.dollarsNote });
  }

  // The default categories — named in the account's language (an English account gets Food, Fuel…); never a system one.
  const categories = ((await api<{ id: number; name: string; isSystem: boolean }[]>('GET', '/api/categories')) ?? []).filter((c) => !c.isSystem);
  const byName = (...names: string[]) => (categories.find((c) => names.includes(c.name)) ?? categories.at(-1))?.id;
  const food = byName('أكل', 'Food');
  const fuel = byName('بنزين', 'Fuel');
  const drinks = byName('شرب', 'Drinks');
  const coffee = byName('قهوة', 'Coffee');
  const other = byName('أخرى', 'Other');
  const sources = (await api<{ id: number; name: string }[]>('GET', '/api/income-sources')) ?? [];
  const salarySource = sources[0]?.id;
  const otherSource = sources[1]?.id ?? salarySource;

  // Income: salary for the last three months, a freelance payment this month.
  for (const m of [-2, -1, 0]) await api('POST', '/api/income', { date: monthDay(m, 1), amount: '28000', walletId: bank, incomeSourceId: salarySource, description: n.salaryNote });
  await api('POST', '/api/income', { date: monthDay(0, 6), amount: '6500', walletId: bank, incomeSourceId: otherSource, description: n.freelanceNote });

  // Expenses over three months.
  const spend: [number, number, string, string, number | undefined, number | undefined][] = [
    [0, 2, '1850', n.groceries, cash, food],
    [0, 3, '640', n.restaurant, bank, food],
    [0, 4, '900', n.fuel, cash, fuel],
    [0, 5, '420', n.pharmacy, cash, other],
    [0, 6, '185', n.coffee, cash, coffee],
    [0, 7, '350', n.internet, bank, other],
    [0, 8, '260', n.water, cash, drinks],
    [0, 9, '2240', n.groceries, bank, food],
    [0, 11, '780', n.restaurant, cash, food],
    [-1, 3, '2100', n.groceries, bank, food],
    [-1, 8, '950', n.fuel, cash, fuel],
    [-1, 15, '1300', n.restaurant, bank, food],
    [-2, 6, '1900', n.groceries, bank, food],
    [-2, 19, '700', n.pharmacy, cash, other],
  ];
  for (const [m, d, amount, description, wallet, category] of spend) await api('POST', '/api/expenses', { date: monthDay(m, d), amount, walletId: wallet ?? bank, categoryId: category, description });

  if (bank && cash) await api('POST', '/api/transfers', { date: monthDay(0, 2), amount: '3000', fromWalletId: bank, toWalletId: cash });
  if (bank && savings) await api('POST', '/api/transfers', { date: monthDay(0, 3), amount: '5000', fromWalletId: bank, toWalletId: savings });

  // Budgets for this month.
  const now = new Date();
  for (const [c, amount] of [[food, '9000'], [fuel, '2000'], [drinks, '600'], [coffee, '400']] as const) {
    if (c) await api('PUT', `/api/budgets/${c}`, { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, scope: 'default', amount });
  }
  for (let m = 1; m <= 12; m++) await api('PUT', `/api/income-plans/${now.getUTCFullYear()}/${m}`, { expectedAmount: '30000' });
  await api('PUT', '/api/salary/schedule', { frequency: 'monthly', anchorDate: daysFromToday(-200), amountSource: 'per_payment', slots: [{ day: 1, amount: '28000' }] });

  // Loans and debts.
  const loan = await api('POST', '/api/loans', { date: daysFromToday(-40), borrowerName: n.borrower, walletId: cash ?? bank, principal: '5000' });
  if (loan) await api('POST', `/api/loans/${loan.id}/repayments`, { date: daysFromToday(-10), amount: '2000', walletId: cash ?? bank });
  const debt = await api('POST', '/api/debts', { date: daysFromToday(-60), lenderName: n.lender, principal: '8000', walletId: bank });
  if (debt) await api('POST', `/api/debts/${debt.id}/repayments`, { date: daysFromToday(-20), amount: '3000', walletId: bank });

  // Association: started three months ago, two installments paid.
  const assoc = await api('POST', '/api/associations', { name: n.association, startDate: monthDay(-2, 1), installmentsCount: 10, shareAmount: '2000' });
  if (assoc) for (const m of [-2, -1]) await api('POST', `/api/associations/${assoc.id}/payments`, { date: monthDay(m, 2), walletId: bank });

  // Credit card with a purchase and an installment plan.
  const card = await api('POST', '/api/credit-cards', { name: n.card, issuer: n.cardIssuer, lastFour: '4821', creditLimit: '60000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: daysFromToday(-200), color: 'gold', network: 'visa', nickname: n.cardNick });
  if (card) {
    ids.card = card.id;
    await api('POST', `/api/credit-cards/${card.id}/purchases`, { date: daysFromToday(-5), amount: '3200', categoryId: food, description: n.restaurant });
    // Bought last month, in a category without a budget, so this month's budget shows ordinary spending.
    const plan = await api<{ plan: { id: number } }>('POST', `/api/credit-cards/${card.id}/installments`, { description: n.tv, amount: '9000', date: monthDay(-1, 12), categoryId: other, count: 6, firstDueDate: daysFromToday(40), method: 'interest_free' });
    if (plan) ids.plan = plan.plan.id;
  }

  // Gold, with today's price (and two earlier ones for the price chart), and a certificate.
  for (const [d, k24, k21] of [[-30, '4890', '4280'], [-14, '5010', '4385'], [0, '5180', '4530']] as const) {
    await api('PUT', '/api/gold/prices', { date: daysFromToday(d), karat: 24, buyPricePerGram: String(Number(k24) + 40), sellPricePerGram: k24 });
    await api('PUT', '/api/gold/prices', { date: daysFromToday(d), karat: 21, buyPricePerGram: String(Number(k21) + 35), sellPricePerGram: k21 });
  }
  await api('POST', '/api/gold', { date: daysFromToday(-150), weightGrams: '10', purchasePrice: '42500', karat: 21, walletId: bank });
  await api('POST', '/api/gold', { date: daysFromToday(-30), weightGrams: '5', purchasePrice: '24800', karat: 24, walletId: savings ?? bank });
  await api('POST', '/api/certificates', { certificateNumber: 'CD-2041', principal: '100000', annualRatePercent: '23.5', maturityDate: daysFromToday(700), durationYears: 3, payoutFrequency: 'monthly', walletId: savings ?? bank });

  // Assets & properties: a half-owned apartment (valued twice), a car and a share in a shop.
  const flat = await api<{ asset: { id: number } }>('POST', '/api/assets', { category: 'real_estate', subtype: 'apartment', name: n.flat, purchaseDate: daysFromToday(-900), purchasePrice: '1800000', currentValue: '2600000', valuedOn: daysFromToday(-200), ownershipPercent: '50', details: { area: '140', areaUnit: 'sqm' } });
  if (flat) {
    await api('POST', `/api/assets/${flat.asset.id}/valuations`, { value: '2900000', valuedOn: daysFromToday(-40) });
    // Valued when bought too, so the five-year chart has earlier years (the shop share, never valued before, keeps them partial).
    await api('POST', `/api/assets/${flat.asset.id}/valuations`, { value: '1800000', valuedOn: daysFromToday(-900) });
  }
  const car = await api<{ asset: { id: number } }>('POST', '/api/assets', { category: 'vehicle', subtype: 'car', name: n.car, purchaseDate: daysFromToday(-700), purchasePrice: '650000', currentValue: '540000', valuedOn: daysFromToday(-100), details: { year: 2022 } });
  if (car) await api('POST', `/api/assets/${car.asset.id}/valuations`, { value: '650000', valuedOn: daysFromToday(-700) });
  await api('POST', '/api/assets', { category: 'business', subtype: 'business_share', name: n.shop, purchasePrice: '120000', currentValue: '150000', valuedOn: daysFromToday(-150), ownershipPercent: '30' });

  // An off-plan apartment bought in installments: booking, contract, monthly and quarterly installments, delivery and maintenance deposit.
  const offPlan = await api<{ asset: { id: number } }>('POST', '/api/assets', {
    category: 'real_estate',
    subtype: 'apartment',
    name: n.offPlan,
    purchaseDate: daysFromToday(-400),
    purchasePrice: '2400000',
    currentValue: '2700000',
    valuedOn: daysFromToday(-30),
    details: { developer: n.developer, unit: 'B-12', floor: '4', rooms: 3, bathrooms: 2, area: '150', areaUnit: 'sqm', propertyStatus: 'under_construction', contractDate: daysFromToday(-400), expectedDelivery: daysFromToday(700) },
  });
  if (offPlan) {
    const id = offPlan.asset.id;
    ids.property = id;
    const line = (body: Record<string, unknown>) => api('POST', `/api/assets/${id}/plan/lines`, body);
    await line({ kind: 'booking', amount: '50000', timing: { mode: 'date', dueDate: daysFromToday(-400) } });
    await line({ kind: 'contract', amount: '200000', timing: { mode: 'date', dueDate: daysFromToday(-370) } });
    await api('POST', `/api/assets/${id}/plan/series`, { kind: 'installment', amount: '20000', intervalMonths: 1, count: 36, startDate: daysFromToday(-340) });
    await api('POST', `/api/assets/${id}/plan/series`, { kind: 'installment', label: n.offPlan.startsWith('شقة') ? 'دفعة ربع سنوية' : 'Quarterly payment', amount: '60000', intervalMonths: 3, count: 8, startDate: daysFromToday(-300) });
    await line({ kind: 'maintenance_deposit', amount: '100000', timing: { mode: 'delivery', relativeMonths: 0, relativeDays: 0 } });
    await line({ kind: 'delivery', amount: '250000', timing: { mode: 'delivery', relativeMonths: 0, relativeDays: 0 } });
    await line({ kind: 'admin_fee', amount: '5000', timing: { mode: 'date', dueDate: daysFromToday(-370) } });
    await api('POST', `/api/assets/${id}/payments`, { date: daysFromToday(-370), amount: '255000', method: 'external', requestId: crypto.randomUUID() });
    if (bank) await api('POST', `/api/assets/${id}/payments`, { date: daysFromToday(-20), amount: '40000', method: 'wallet', walletId: bank, requestId: crypto.randomUUID() });
    await api('POST', `/api/assets/${id}/updates`, { date: daysFromToday(-15), text: n.offPlan.startsWith('شقة') ? 'انتهى صب الدور الرابع' : 'The fourth floor slab is done' });
  }

  // A Time Share: a chalet week every summer, bought with a down payment and quarterly installments; maintenance by use.
  const ar = n.offPlan.startsWith('شقة');
  const ts = await api<{ asset: { id: number } }>('POST', '/api/assets', {
    category: 'time_share',
    subtype: 'time_share',
    name: ar ? 'تايم شير الساحل' : 'North Coast Time Share',
    purchaseDate: daysFromToday(-500),
    purchasePrice: '180000',
    currentValue: '180000',
    details: {
      resort: ar ? 'قرية سياحية بالساحل الشمالي' : 'A North Coast holiday village',
      unitName: ar ? 'شاليه بحري' : 'Sea-view chalet',
      unitNumber: 'C-07',
      maxPersons: 6,
      usageAmount: 1,
      usageUnit: 'weeks',
      ownershipStart: daysFromToday(-500),
      maintenanceUsed: '5000',
      maintenanceUnused: '800',
      maintenanceDueMonth: 3,
      maintenanceDueDay: 31,
      periods: [{ label: ar ? 'الأسبوع 28' : 'Week 28', from: '07-10', to: '07-17' }],
      beneficiaries: [{ name: ar ? 'سارة' : 'Sara', relation: ar ? 'ابنة' : 'Daughter', sharePercent: '50' }, { name: ar ? 'عمر' : 'Omar', relation: ar ? 'ابن' : 'Son', sharePercent: '50' }],
    },
  });
  if (ts) {
    const id = ts.asset.id;
    ids.timeshare = id;
    await api('POST', `/api/assets/${id}/plan/lines`, { kind: 'down_payment', amount: '60000', timing: { mode: 'date', dueDate: daysFromToday(-500) } });
    await api('POST', `/api/assets/${id}/plan/series`, { kind: 'installment', amount: '15000', intervalMonths: 3, count: 8, startDate: daysFromToday(-410) });
    await api('POST', `/api/assets/${id}/payments`, { date: daysFromToday(-30), amount: '135000', method: 'external', requestId: crypto.randomUUID() });
    const year = Number(daysFromToday(0).slice(0, 4));
    await api('PUT', `/api/assets/${id}/timeshare/years`, { year: year - 1, willUse: true });
    await api('PUT', `/api/assets/${id}/timeshare/years`, { year, willUse: false });
    await api('PUT', `/api/assets/${id}/timeshare/years`, { year: year + 1, willUse: null });
    await api('POST', `/api/assets/${id}/plan/lines`, { kind: 'change_fee', amount: '750', timing: { mode: 'date', dueDate: daysFromToday(20) } });
  }

  // Stock portfolio with two holdings, prices and a savings cloud.
  const portfolio = await api<{ portfolio: { id: number } } & { id?: number }>('POST', '/api/investments/portfolios', { name: n.portfolio, initialDate: daysFromToday(-120), initialCapital: '150000' });
  const pid = portfolio?.portfolio?.id ?? portfolio?.id;
  if (pid) {
    ids.portfolio = pid;
    const a = await api<{ assetId: number }>('POST', `/api/investments/portfolios/${pid}/assets`, { name: n.stockA, symbol: 'COMI' });
    const b = await api<{ assetId: number }>('POST', `/api/investments/portfolios/${pid}/assets`, { name: n.stockB, symbol: 'TMGH' });
    if (a) {
      ids.asset = a.assetId;
      await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'buy', tradeDate: daysFromToday(-100), assetId: a.assetId, quantity: '500', unitPrice: '82.5', fees: '60' });
      await api('PUT', `/api/investments/assets/${a.assetId}/price`, { price: '96.4', priceDate: daysFromToday(-1) });
    }
    if (b) {
      await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'buy', tradeDate: daysFromToday(-80), assetId: b.assetId, quantity: '800', unitPrice: '58', fees: '70' });
      await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'sell', tradeDate: daysFromToday(-15), assetId: b.assetId, quantity: '200', unitPrice: '66', fees: '25' });
      await api('PUT', `/api/investments/assets/${b.assetId}/price`, { price: '63.2', priceDate: daysFromToday(-1) });
    }
    // A closed position you keep pricing (the watchlist shows its move since the sale), a stock you only watch,
    // and a dividend received without its stock (unassigned until linked).
    const c = await api<{ assetId: number }>('POST', `/api/investments/portfolios/${pid}/assets`, { name: n.stockC, symbol: 'ABUK' });
    if (c) {
      await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'buy', tradeDate: daysFromToday(-70), assetId: c.assetId, quantity: '300', unitPrice: '38', fees: '30' });
      await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'sell', tradeDate: daysFromToday(-30), assetId: c.assetId, quantity: '300', unitPrice: '45', fees: '35' });
      await api('PUT', `/api/investments/assets/${c.assetId}/price`, { price: '41.5', priceDate: daysFromToday(-2) });
      await api('PUT', `/api/investments/assets/${c.assetId}/price`, { price: '42.3', priceDate: daysFromToday(-1) });
    }
    const d = await api<{ assetId: number }>('POST', `/api/investments/portfolios/${pid}/assets`, { name: n.stockD, symbol: 'FWRY' });
    if (d) await api('PUT', `/api/investments/assets/${d.assetId}/price`, { price: '12.6', priceDate: daysFromToday(-1) });
    await api('POST', `/api/investments/portfolios/${pid}/transactions`, { type: 'dividend', tradeDate: daysFromToday(-20), amount: '150' });
    await api('POST', '/api/investments/clouds', { portfolioId: pid, name: n.cloud, apy: '22', startDate: daysFromToday(-60), returnMode: 'simulated', startingBalance: '20000', fromPortfolioCash: true });
  }

  // Recurring rent.
  await api('POST', '/api/recurring-transactions', { kind: 'expense', name: n.rent, amount: '7000', walletId: bank, categoryId: other, frequency: 'monthly', startDate: nextMonthStart(), autoCreate: false });

  // Life events (Pro): a wedding planned item by item with three funding plans, and a car planned simply.
  if (pro) {
    await api('POST', '/api/billing/trial', {});
    const wedding = await api<{ id: number }>('POST', '/api/life-events', {
      name: n.wedding,
      description: n.weddingNote,
      template: 'marriage',
      mode: 'advanced',
      targetAmount: '420000',
      currency: 'EGP',
      targetDate: daysFromToday(300),
      initialAmount: '60000',
      walletId: savings,
      priority: 'high',
      inflationRate: '12',
      items: [
        { name: n.jewelry, plannedAmount: '150000', priority: 'essential', dueDate: daysFromToday(45) },
        { name: n.venue, plannedAmount: '90000', priority: 'essential', dueDate: daysFromToday(280) },
        { name: n.furniture, plannedAmount: '160000', priority: 'important', dueDate: daysFromToday(240) },
        { name: n.honeymoon, plannedAmount: '40000', priority: 'optional', dueDate: daysFromToday(310) },
      ],
    });
    if (wedding && bank) {
      for (const [d, amount] of [[-60, '8000'], [-30, '9000']] as const) {
        await api('POST', `/api/life-events/${wedding.id}/entries`, { kind: 'contribution', amount, date: daysFromToday(d), walletId: bank, createTransaction: true, confirm: true, requestId: crypto.randomUUID() });
      }
      const monthly = { kind: 'monthly_income', amount: '12000', currency: 'EGP', frequency: 'monthly', startDate: daysFromToday(30) };
      await api('POST', `/api/life-events/${wedding.id}/plans`, { name: n.cashPlan, strategy: 'cash', sources: [monthly, { kind: 'bonus', amount: '1500', currency: 'USD', rate: '48.7', frequency: 'once', startDate: daysFromToday(120) }] });
      await api('POST', `/api/life-events/${wedding.id}/plans`, { name: n.loanPlan, strategy: 'installment', downPayment: '150000', installmentMonths: 24, financingRate: '18', sources: [monthly] });
      await api('POST', `/api/life-events/${wedding.id}/plans`, { name: n.laterPlan, strategy: 'postpone', postponeMonths: 6, sources: [monthly] });
    }
    await api('POST', '/api/life-events', { name: n.lifeCar, template: 'car', targetAmount: '650000', currency: 'EGP', targetDate: daysFromToday(380), initialAmount: '120000', priority: 'medium', inflationRate: '15' });
  }

  // Freelance: a client and a project.
  const client = await api('POST', '/api/freelance/clients', { name: n.client });
  if (client) {
    ids.client = client.id;
    const project = await api('POST', '/api/freelance/projects', { clientId: client.id, name: n.project, agreedAmount: '40000', startDate: daysFromToday(-30), deadline: daysFromToday(30) });
    if (project) ids.project = project.id;
  }

  // The XP the demo earned levels it up: read the summary (it awards the day's visit) and mark the new level
  // seen, so the level-up dialog doesn't cover the first screenshot.
  await api('GET', '/api/gamification');
  await api('POST', '/api/gamification/level-up/seen');

  return { ids, problems };
}
