/**
 * Stock-exchange administration (admins only; the route config checks the
 * role on every request). Runs with the API's own database rights on global
 * reference data: exchanges, the security catalogue, market-data runs and
 * settings. Where users' holdings are involved only counts are read — never
 * who holds what — and nothing here writes a portfolio, holding, price the
 * user entered, transaction or wallet.
 */
import {
  type AdminCatalogOffering,
  type CatalogOfferingInput,
  type OfferingPhase,
  type AdminMarketOverview,
  type AdminStockActivity,
  type AdminMarketSecurity,
  type AdminMarketSecurityPage,
  FinancialRuleError,
  type MarketExchange,
  type MarketExchangeInput,
  type MarketRun,
  type MarketSecuritiesQuery,
  type MarketSecurityInput,
  type MarketSettings,
  type MarketSettingsInput,
  PROVIDER_QUOTE_STALE_DAYS,
  addDays,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { likePattern, mapRow, mapRows } from '../lib/rows';
import type { MarketData } from '../market-data/provider';
import { type RefreshOutcome, refreshMarketData } from '../market-data/refresh';
import * as offerings from '../repositories/investment-subscriptions.repo';

const MANUAL = 'manual';

// ---------------------------------------------------------------- overview

async function settings(q: Queryable): Promise<MarketSettings> {
  const { rows } = await q.query('SELECT auto_refresh, symbols_refresh_days, updated_at FROM market_settings');
  return mapRow<MarketSettings>(rows[0]!);
}

export async function overview(q: Queryable, market: MarketData): Promise<AdminMarketOverview> {
  const staleBefore = addDays(today(), -PROVIDER_QUOTE_STALE_DAYS);
  const [ex, sec, pricing, last, failures] = await Promise.all([
    q.query<{ total: number; active: number }>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'active')::int AS active FROM market_exchanges`),
    q.query<{ total: number; active: number; archived: number; provider: number; manual: number; missing_arabic: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE active)::int AS active, count(*) FILTER (WHERE NOT active)::int AS archived,
              count(*) FILTER (WHERE provider <> $1)::int AS provider, count(*) FILTER (WHERE provider = $1)::int AS manual,
              count(*) FILTER (WHERE active AND name_ar IS NULL)::int AS missing_arabic
         FROM market_securities`,
      [MANUAL],
    ),
    // Securities some holding values with the provider's price: counts only, no account.
    q.query<{ priced: number; without_quote: number; stale: number; latest: string | null }>(
      `WITH used AS (SELECT DISTINCT s.id FROM investment_assets a JOIN market_securities s ON s.id = a.security_id WHERE a.price_source = 'provider' AND s.active),
            latest AS (SELECT u.id, max(qu.market_date) AS d FROM used u LEFT JOIN market_quotes qu ON qu.security_id = u.id GROUP BY u.id)
       SELECT count(*)::int AS priced, count(*) FILTER (WHERE d IS NULL)::int AS without_quote, count(*) FILTER (WHERE d < $1::date)::int AS stale,
              (SELECT max(market_date)::text FROM market_quotes) AS latest
         FROM latest`,
      [staleBefore],
    ),
    q.query<{ kind: string; at: Date | string }>(`SELECT kind, max(finished_at) AS at FROM market_data_runs WHERE status = 'ok' GROUP BY kind`),
    q.query(`SELECT id, provider, kind, status, detail, counts, started_at, finished_at FROM market_data_runs WHERE status <> 'ok' ORDER BY finished_at DESC, id DESC LIMIT 10`),
  ]);
  const s = sec.rows[0]!;
  const p = pricing.rows[0]!;
  const lastSuccess: Record<string, string | null> = { symbols: null, quotes: null, benchmarks: null, news: null };
  for (const r of last.rows) lastSuccess[r.kind] = r.at instanceof Date ? r.at.toISOString() : r.at;
  return {
    provider: {
      state: market.state,
      id: market.providerId,
      name: market.providerName,
      dataType: market.dataType,
      newsState: market.news?.state ?? 'not_configured',
      benchmarks: market.benchmarks?.length ?? 0,
      canSync: market.state === 'active' && market.provider !== null,
    },
    exchanges: ex.rows[0]!,
    securities: { total: s.total, active: s.active, archived: s.archived, provider: s.provider, manual: s.manual, missingArabic: s.missing_arabic },
    pricing: { providerPricedSecurities: p.priced, withoutQuote: p.without_quote, stale: p.stale, staleAfterDays: PROVIDER_QUOTE_STALE_DAYS, latestQuoteDate: p.latest },
    lastSuccess,
    recentFailures: mapRows<MarketRun>(failures.rows),
    settings: await settings(q),
    activity: await stockActivity(q),
  };
}

/**
 * How accounts use the stock market: counts over all accounts only (the API's
 * own rights, admins only) — never an account, a name, a holding or an amount
 * of money. Points are counted from the global ledger (stock rules).
 */
async function stockActivity(q: Queryable): Promise<AdminStockActivity> {
  const one = async <T>(sql: string) => (await q.query<T>(sql)).rows[0]!;
  const p = await one<{ users: number; active: number; archived: number; linked: number }>(
    `SELECT count(DISTINCT user_id) FILTER (WHERE status = 'active')::int AS users, count(*) FILTER (WHERE status = 'active')::int AS active,
            count(*) FILTER (WHERE status = 'archived')::int AS archived, count(*) FILTER (WHERE status = 'active' AND funding_mode = 'linked')::int AS linked
       FROM investment_portfolios`,
  );
  const c = await one<{ active: number }>(`SELECT count(*)::int AS active FROM investment_clouds WHERE status = 'active'`);
  const o = await one<{ published: number; archived: number; followed: number; entered: number; unverified: number }>(
    `SELECT (SELECT count(*) FROM market_offerings WHERE status = 'published')::int AS published, (SELECT count(*) FROM market_offerings WHERE status = 'archived')::int AS archived,
            count(*) FILTER (WHERE catalog_id IS NOT NULL)::int AS followed, count(*) FILTER (WHERE catalog_id IS NULL)::int AS entered,
            count(*) FILTER (WHERE verification = 'unverified')::int AS unverified
       FROM investment_offerings`,
  );
  const a = await one<{ draft: number; submitted: number; completed: number; rejected: number; cancelled: number; awaiting: number; refunds: number }>(
    `WITH held AS (
       SELECT subscription_id AS id,
              sum(CASE type WHEN 'subscription_payment' THEN net_amount WHEN 'subscription_refund' THEN -net_amount WHEN 'fee' THEN -net_amount WHEN 'buy' THEN -net_amount ELSE 0 END) AS held
         FROM investment_transactions WHERE subscription_id IS NOT NULL AND reversed_at IS NULL GROUP BY subscription_id)
     SELECT count(*) FILTER (WHERE s.status = 'draft')::int AS draft, count(*) FILTER (WHERE s.status = 'submitted')::int AS submitted,
            count(*) FILTER (WHERE s.status = 'completed')::int AS completed, count(*) FILTER (WHERE s.status = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE s.status = 'cancelled')::int AS cancelled,
            count(*) FILTER (WHERE s.status = 'submitted' AND s.allocation_final_on IS NULL)::int AS awaiting,
            count(*) FILTER (WHERE coalesce(h.held, 0) > 0 AND (s.allocation_final_on IS NOT NULL OR s.status IN ('rejected', 'cancelled')))::int AS refunds
       FROM investment_subscription_applications s LEFT JOIN held h ON h.id = s.id`,
  );
  const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM investment_corporate_actions WHERE action_type = 'rights' AND status <> 'cancelled'`);
  const pts = await one<{ users: number; awards: number; points: number; recent: number }>(
    `SELECT count(DISTINCT user_id)::int AS users, count(*)::int AS awards, coalesce(sum(xp), 0)::int AS points,
            coalesce(sum(xp) FILTER (WHERE created_at >= now() - interval '30 days'), 0)::int AS recent
       FROM xp_transactions WHERE action LIKE 'stock\\_%'`,
  );
  return {
    users: p.users,
    portfolios: { active: p.active, archived: p.archived, linkedToWallets: p.linked },
    clouds: { active: c.active },
    offerings: { calendarPublished: o.published, calendarArchived: o.archived, followedCopies: o.followed, userEntered: o.entered, unverified: o.unverified },
    applications: { draft: a.draft, submitted: a.submitted, completed: a.completed, rejected: a.rejected, cancelled: a.cancelled, awaitingResult: a.awaiting, refundsPending: a.refunds },
    rightsPositions: r.n,
    points: { users: pts.users, awards: pts.awards, points: pts.points, last30Days: pts.recent },
  };
}

export async function runs(q: Queryable, limit = 30): Promise<MarketRun[]> {
  const { rows } = await q.query('SELECT id, provider, kind, status, detail, counts, started_at, finished_at FROM market_data_runs ORDER BY finished_at DESC, id DESC LIMIT $1', [limit]);
  return mapRows<MarketRun>(rows);
}

export async function updateSettings(db: Database, input: MarketSettingsInput): Promise<MarketSettings> {
  await db.query('UPDATE market_settings SET auto_refresh = $1, symbols_refresh_days = $2', [input.autoRefresh, input.symbolsRefreshDays]);
  return settings(db);
}

/** A manual sync: only with an active (configured + licensed) provider, at most once a minute. */
export async function sync(db: Database, market: MarketData): Promise<RefreshOutcome> {
  if (market.state !== 'active' || !market.provider) {
    throw new FinancialRuleError('INVALID_STATE', market.state === 'pending_license' ? 'مزود الأسعار مُعدّ لكن ترخيص العرض غير مؤكد؛ لا يُستدعى قبل تأكيده' : 'لا يوجد مزود أسعار مُعدّ على الخادم؛ الأسعار يدوية فقط');
  }
  const { rows } = await db.query<{ recent: boolean }>(`SELECT EXISTS (SELECT 1 FROM market_data_runs WHERE provider = $1 AND finished_at > now() - interval '60 seconds') AS recent`, [market.providerId]);
  if (rows[0]!.recent) throw new FinancialRuleError('INVALID_STATE', 'تمت مزامنة قبل أقل من دقيقة؛ انتظر قليلاً ثم أعد المحاولة');
  return refreshMarketData(db, market, true);
}

// ---------------------------------------------------------------- exchanges

const EXCHANGE = `e.code, e.name_ar, e.name_en, e.country, e.currency, e.timezone, e.trading_days, to_char(e.session_open, 'HH24:MI') AS session_open,
  to_char(e.session_close, 'HH24:MI') AS session_close, e.status, e.notes, e.created_at, e.updated_at,
  (SELECT count(*)::int FROM market_securities s WHERE s.exchange = e.code AND s.active) AS securities`;

export async function listExchanges(q: Queryable): Promise<MarketExchange[]> {
  const { rows } = await q.query(`SELECT ${EXCHANGE} FROM market_exchanges e ORDER BY e.status, e.code`);
  return mapRows<MarketExchange>(rows).map((e) => ({ ...e, tradingDays: (e.tradingDays ?? []).map(Number) }));
}

async function requireExchange(q: Queryable, code: string): Promise<MarketExchange> {
  const { rows } = await q.query(`SELECT ${EXCHANGE} FROM market_exchanges e WHERE e.code = $1`, [code]);
  if (!rows[0]) throw new NotFoundError('البورصة غير موجودة');
  return mapRow<MarketExchange>(rows[0]);
}

const exchangeValues = (v: MarketExchangeInput) => [v.nameAr, v.nameEn, v.country, v.currency, v.timezone, v.tradingDays, v.sessionOpen, v.sessionClose, v.notes];

export async function createExchange(db: Database, input: MarketExchangeInput): Promise<void> {
  const { rows } = await db.query<{ exists: boolean }>('SELECT EXISTS (SELECT 1 FROM market_exchanges WHERE code = $1) AS exists', [input.code]);
  if (rows[0]!.exists) throw new FinancialRuleError('DUPLICATE', 'يوجد بورصة بنفس الكود', { field: 'code' });
  await db.query(
    `INSERT INTO market_exchanges (name_ar, name_en, country, currency, timezone, trading_days, session_open, session_close, notes, code)
     VALUES ($1, $2, $3, $4, $5, $6::smallint[], $7, $8, $9, $10)`,
    [...exchangeValues(input), input.code],
  );
}

/** The code is the key securities point at: it never changes. */
export async function updateExchange(db: Database, code: string, input: MarketExchangeInput): Promise<void> {
  await requireExchange(db, code);
  if (input.code !== code) throw new FinancialRuleError('INVALID_INPUT', 'لا يتغير كود البورصة؛ أضف بورصة جديدة إن لزم', { field: 'code' });
  await db.query(
    `UPDATE market_exchanges SET name_ar = $1, name_en = $2, country = $3, currency = $4, timezone = $5, trading_days = $6::smallint[], session_open = $7, session_close = $8, notes = $9
      WHERE code = $10`,
    [...exchangeValues(input), code],
  );
}

/** Archive only an exchange without active securities (archive or move them first). */
export async function setExchangeStatus(db: Database, code: string, status: 'active' | 'archived'): Promise<void> {
  const e = await requireExchange(db, code);
  if (status === 'archived' && e.securities > 0) throw new FinancialRuleError('IN_USE', `لهذه البورصة ${e.securities} ورقة مالية نشطة؛ أرشفها أولاً`);
  await db.query('UPDATE market_exchanges SET status = $1 WHERE code = $2', [status, code]);
}

// ---------------------------------------------------------------- securities

const SECURITY = `s.id, s.exchange, s.symbol, s.name_ar, s.name_en, s.isin, s.currency, s.provider, s.active, s.admin_archived, s.verified_at, s.admin_edited_at,
  (SELECT count(*)::int FROM investment_assets a WHERE a.security_id = s.id) AS in_use,
  (SELECT max(market_date)::text FROM market_quotes qu WHERE qu.security_id = s.id) AS latest_quote_date`;

export async function listSecurities(q: Queryable, f: MarketSecuritiesQuery): Promise<AdminMarketSecurityPage> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => (params.push(value), where.push(sql.replace('?', `$${params.length}`)));
  if (f.search) {
    params.push(likePattern(f.search));
    where.push(`(s.symbol ILIKE $${params.length} OR s.name_ar ILIKE $${params.length} OR s.name_en ILIKE $${params.length} OR s.isin ILIKE $${params.length})`);
  }
  if (f.exchange) add('s.exchange = ?', f.exchange.toUpperCase());
  if (f.status) where.push(f.status === 'active' ? 's.active' : 'NOT s.active');
  if (f.source) add(f.source === 'manual' ? 's.provider = ?' : 's.provider <> ?', MANUAL);
  if (f.missingArabic === 'true') where.push('s.name_ar IS NULL');
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = f.sort === 'name' ? 'coalesce(s.name_ar, s.name_en), s.symbol' : f.sort === 'updated' ? 'greatest(s.verified_at, coalesce(s.admin_edited_at, s.verified_at)) DESC, s.symbol' : 's.symbol, s.exchange';
  const total = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_securities s ${clause}`, params)).rows[0]!.n;
  const { rows } = await q.query(`SELECT ${SECURITY} FROM market_securities s ${clause} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [
    ...params,
    f.pageSize,
    (f.page - 1) * f.pageSize,
  ]);
  return { items: mapRows<AdminMarketSecurity>(rows), total, page: f.page, pageSize: f.pageSize };
}

async function requireSecurity(q: Queryable, id: number): Promise<AdminMarketSecurity> {
  const { rows } = await q.query(`SELECT ${SECURITY} FROM market_securities s WHERE s.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الورقة المالية غير موجودة');
  return mapRow<AdminMarketSecurity>(rows[0]);
}

async function checkListing(q: Queryable, input: MarketSecurityInput, exceptId = 0) {
  const { rows } = await q.query<{ status: string }>('SELECT status FROM market_exchanges WHERE code = $1', [input.exchange]);
  if (!rows[0]) throw new FinancialRuleError('INVALID_REFERENCE', 'البورصة غير موجودة', { field: 'exchange' });
  if (rows[0].status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'البورصة مؤرشفة', { field: 'exchange' });
  const dup = await q.query('SELECT 1 FROM market_securities WHERE exchange = $1 AND symbol = $2 AND id <> $3', [input.exchange, input.symbol, exceptId]);
  if (dup.rows.length) throw new FinancialRuleError('DUPLICATE', 'هذا الرمز مسجل بالفعل في هذه البورصة', { field: 'symbol' });
}

/** A security an admin enters (provider "manual", verified by the admin now). */
export async function createSecurity(db: Database, input: MarketSecurityInput): Promise<number> {
  await checkListing(db, input);
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO market_securities (exchange, symbol, name_ar, name_en, isin, currency, provider, active, verified_at, admin_edited_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, true, now(), now()) RETURNING id`,
    [input.exchange, input.symbol, input.nameAr, input.nameEn, input.isin, input.currency, MANUAL],
  );
  return rows[0]!.id;
}

/**
 * Edit a security. Provider-listed: only the names (kept through later
 * syncs); the symbol, exchange, ISIN and currency are the provider's.
 * Admin-entered: everything, but the symbol and exchange stay while any
 * holding points at it. Holdings keep their own copy of the name and symbol,
 * so no user record changes.
 */
export async function updateSecurity(db: Database, id: number, input: MarketSecurityInput): Promise<void> {
  const s = await requireSecurity(db, id);
  if (s.provider !== MANUAL) {
    if (input.symbol !== s.symbol || input.exchange !== s.exchange || input.isin !== s.isin || input.currency !== s.currency) {
      throw new FinancialRuleError('INVALID_INPUT', 'بيانات هذه الورقة من مزود الأسعار؛ يمكن تصحيح الاسمين فقط', { field: 'symbol' });
    }
  } else {
    if ((input.symbol !== s.symbol || input.exchange !== s.exchange) && s.inUse > 0) {
      throw new FinancialRuleError('IN_USE', `الرمز مستخدم في ${s.inUse} سهم لدى المستخدمين؛ لا يتغير الرمز أو البورصة`, { field: 'symbol' });
    }
    await checkListing(db, input, id);
  }
  await db.query(
    `UPDATE market_securities SET exchange = $1, symbol = $2, name_ar = $3, name_en = $4, isin = $5, currency = $6, admin_edited_at = now() WHERE id = $7`,
    [input.exchange, input.symbol, input.nameAr, input.nameEn, input.isin, input.currency, id],
  );
}

/** Archive (hidden from search, no new quotes; holdings keep their history) or restore. */
export async function setSecurityStatus(db: Database, id: number, status: 'active' | 'archived'): Promise<{ inUse: number }> {
  const s = await requireSecurity(db, id);
  await db.query('UPDATE market_securities SET active = $1, admin_archived = $2 WHERE id = $3', [status === 'active', status === 'archived', id]);
  return { inUse: s.inUse };
}

// ---------------------------------------------------------------- offering calendar (IPOs, offerings, rights issues)

/**
 * The official offering calendar: entered from the issuer's / exchange's
 * announcement, with its source and the date it was checked (required).
 * Users follow an entry as their own copy; changes here never rewrite a
 * user's copy or application — they see that the calendar changed and may
 * take the new terms. Counts of followers only, never who.
 */
export async function listOfferings(q: Queryable): Promise<AdminCatalogOffering[]> {
  const [list, followers] = await Promise.all([offerings.listCatalog(q, { includeArchived: true }), offerings.catalogFollowers(q)]);
  return list.map((o) => ({ ...o, followers: followers.get(o.id) ?? 0 }));
}

async function requireOffering(q: Queryable, id: number) {
  const o = await offerings.getCatalog(q, id);
  if (!o) throw new NotFoundError('الطرح غير موجود');
  return o;
}

async function checkOffering(q: Queryable, input: CatalogOfferingInput) {
  const ex = (await listExchanges(q)).find((e) => e.code === input.exchange);
  if (!ex || ex.status !== 'active') throw new FinancialRuleError('INVALID_REFERENCE', 'اختر بورصة مفعّلة', { field: 'exchange' });
  if (input.securityId) {
    const { rows } = await q.query<{ symbol: string }>('SELECT symbol FROM market_securities WHERE id = $1', [input.securityId]);
    if (!rows[0]) throw new FinancialRuleError('INVALID_REFERENCE', 'الورقة المالية غير موجودة', { field: 'securityId' });
    if (input.symbol && rows[0].symbol !== input.symbol) throw new FinancialRuleError('INVALID_INPUT', `رمز الورقة المختارة ${rows[0].symbol}`, { field: 'symbol' });
  }
}

export async function createOffering(db: Database, input: CatalogOfferingInput): Promise<number> {
  await checkOffering(db, input);
  return offerings.insertCatalog(db, input);
}

export async function updateOffering(db: Database, id: number, input: CatalogOfferingInput): Promise<void> {
  await requireOffering(db, id);
  await checkOffering(db, input);
  await offerings.updateCatalog(db, id, input);
}

export async function setOfferingPhase(db: Database, id: number, phase: OfferingPhase, reason: string | null): Promise<void> {
  await requireOffering(db, id);
  await offerings.setCatalogPhase(db, id, phase, reason);
}

/** Archive: no longer offered to users who don't follow it (their copies stay). */
export async function setOfferingStatus(db: Database, id: number, status: 'published' | 'archived'): Promise<void> {
  await requireOffering(db, id);
  await offerings.setCatalogStatus(db, id, status);
}
