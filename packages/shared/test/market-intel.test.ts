import { describe, expect, it } from 'vitest';
import {
  type IntelItem,
  MIN_SENTIMENT_STORIES,
  articleImpact,
  articleReliability,
  eventImpact,
  eventReliability,
  groupStories,
  headlineEventType,
  headlineSimilarity,
  itemDate,
  relevance,
  safeLink,
  sentiment,
  upcomingDate,
} from '../src';

const stock = (over: Partial<IntelItem['stocks'][number]> = {}) => ({ assetId: 1, name: 'A', symbol: 'AAA', portfolioId: 1, portfolioName: 'P', held: true, signals: [], ...over });
const article = (key: string, headline: string, publishedAt: string, over: Partial<IntelItem> = {}): IntelItem => {
  const reliability = over.reliability ?? 'established_publisher';
  return {
    key,
    kind: 'article',
    category: 'company_news',
    eventType: null,
    headline,
    publisher: 'x',
    url: `https://x.example/${key}`,
    publishedAt,
    retrievedAt: publishedAt,
    event: null,
    reliability,
    stocks: [stock()],
    impact: articleImpact(headline, reliability),
    storyKey: key,
    similar: 0,
    relevance: 0,
    ...over,
  };
};

describe('reliability', () => {
  it('official only for the exchange or the regulator; established publishers by host; everything else unverified', () => {
    expect(articleReliability('https://www.egx.com.eg/ar/News.aspx?id=1')).toBe('official_disclosure');
    expect(articleReliability('https://fra.gov.eg/x')).toBe('official_disclosure');
    expect(articleReliability('https://egx.com.eg.evil.example/x')).toBe('unverified');
    expect(articleReliability('https://www.zawya.com/en/x')).toBe('established_publisher');
    expect(articleReliability('https://english.mubasher.info/x')).toBe('established_publisher');
    expect(articleReliability('https://random.blog/x')).toBe('unverified');
    expect(articleReliability(null)).toBe('unverified');
    expect(articleReliability('javascript:alert(1)')).toBe('unverified');
    expect(articleReliability('https://feed.example/x', { licensedHosts: ['feed.example'] })).toBe('licensed_publisher');
  });
  it('a recorded event: official only when you verified it and its link is official; never from an unverified claim', () => {
    expect(eventReliability('user_verified', 'https://www.egx.com.eg/x')).toBe('official_disclosure');
    expect(eventReliability('unverified', 'https://www.egx.com.eg/x')).toBe('user_recorded');
    expect(eventReliability('provider_verified', null)).toBe('licensed_publisher');
    expect(eventReliability('user_verified', 'خطاب الشركة')).toBe('user_recorded');
  });
  it('a reference is a link only when it is an http(s) URL', () => {
    expect(safeLink(' https://a.example/x ')).toBe('https://a.example/x');
    expect(safeLink('خطاب رقم 5')).toBeNull();
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink(null)).toBeNull();
  });
});

describe('event type from a headline (Arabic and English)', () => {
  it.each([
    ['COMI board proposes cash dividend of EGP 2', 'dividend'],
    ['الشركة تعلن توزيع أرباح نقدية', 'dividend'],
    ['دعوة الجمعية العامة العادية للانعقاد', 'general_assembly'],
    ['موافقة على زيادة رأس المال', 'capital_increase'],
    ['Board approves 2-for-1 stock split', 'split'],
    ['توزيع أسهم مجانية بواقع سهم لكل 5', 'bonus'],
    ['Rights issue opens for subscription', 'rights'],
    ['Company completes acquisition of rival', 'merger'],
    ['صافي أرباح الشركة يرتفع 20%', 'earnings'],
    ['Q3 financial statements published', 'financial_statements'],
    ['إيقاف التداول على السهم', 'suspension'],
    ['استئناف التداول على السهم', 'resumption'],
    ['إفصاح عن تعاقد جديد', 'disclosure'],
    ['Shares were steady today', null],
  ])('%s → %s', (headline, type) => {
    expect(headlineEventType(headline)).toBe(type);
  });
});

describe('impact (context, not a forecast)', () => {
  it('from the headline words, with the words as evidence; never high confidence', () => {
    // Two words, but a public publisher: low. Medium needs a licensed or official source.
    expect(articleImpact('Net profit rises on record sales', 'established_publisher')).toMatchObject({ direction: 'positive', confidence: 'low', reason: 'positive_terms', evidence: ['rises', 'record'], confirmed: false });
    expect(articleImpact('Net profit rises on record sales', 'licensed_publisher')).toMatchObject({ confidence: 'medium' });
    expect(articleImpact('Net profit rises', 'unverified')).toMatchObject({ direction: 'positive', confidence: 'low' });
    expect(articleImpact('تراجع الأرباح وخسائر في الربع', 'official_disclosure')).toMatchObject({ direction: 'negative', confidence: 'medium', confirmed: true });
    expect(articleImpact('Sales rise but margins fall', 'official_disclosure')).toMatchObject({ direction: 'neutral', confidence: 'low', reason: 'mixed_terms' });
    expect(articleImpact('Company holds meeting', 'official_disclosure')).toMatchObject({ direction: 'neutral', confidence: 'insufficient', reason: 'no_terms', evidence: [] });
    for (const h of ['Profit surges, record growth, wins award', 'أرباح قياسية ونمو وقفزة']) expect(articleImpact(h, 'official_disclosure').confidence).not.toBe('high');
  });
  it('a recorded event by its kind; high only when verified against an official link; cancelled says so', () => {
    expect(eventImpact('cash_dividend', false, 'user_verified', 'official_disclosure')).toMatchObject({ direction: 'positive', confidence: 'high', confirmed: true });
    expect(eventImpact('cash_dividend', false, 'unverified', 'user_recorded')).toMatchObject({ direction: 'positive', confidence: 'low', confirmed: false });
    expect(eventImpact('split', false, 'user_verified', 'user_recorded')).toMatchObject({ direction: 'neutral', confidence: 'medium', reason: 'no_value_change' });
    expect(eventImpact('rights', false, 'unverified', 'user_recorded')).toMatchObject({ reason: 'rights_dilution' });
    expect(eventImpact('bonus', true, 'user_verified', 'official_disclosure')).toMatchObject({ direction: 'neutral', confidence: 'low', reason: 'cancelled' });
  });
});

describe('duplicates', () => {
  it('near-identical headlines about the same stock within 3 days are one story, led by the most reliable; each keeps its own link', () => {
    const a = article('article-1', 'Test Co net profit rises 20% on record sales', '2026-11-01T08:00:00Z', { reliability: 'unverified' });
    const b = article('article-2', 'Test Co net profit rises 20% on record sales growth', '2026-11-02T08:00:00Z', { reliability: 'established_publisher' });
    const c = article('article-3', 'Test Co net profit rises 20% on record sales', '2026-11-09T08:00:00Z');
    const other = article('article-4', 'Test Co net profit rises 20% on record sales', '2026-11-01T09:00:00Z', { stocks: [stock({ assetId: 2 })] });
    const g = groupStories([a, b, c, other]);
    expect(headlineSimilarity(a.headline!, b.headline!)).toBeGreaterThanOrEqual(0.7);
    expect(g.get('article-1')).toEqual({ storyKey: 'article-2', similar: 1 });
    expect(g.get('article-2')).toEqual({ storyKey: 'article-2', similar: 1 });
    expect(g.get('article-3')).toEqual({ storyKey: 'article-3', similar: 0 }); // a week later
    expect(g.get('article-4')).toEqual({ storyKey: 'article-4', similar: 0 }); // another stock
    expect(headlineSimilarity('Profits rise', 'Shares fall sharply')).toBe(0);
  });
});

describe('dates and relevance', () => {
  const event = (dates: Partial<NonNullable<IntelItem['event']>['dates']>, cancelled = false): NonNullable<IntelItem['event']> => ({
    source: 'action',
    id: 1,
    kind: 'bonus',
    state: 'announced',
    cancelled,
    verification: 'unverified',
    provenance: 'manual',
    sourceReference: null,
    terms: { ratioNew: '1', ratioBase: '5', perShare: null, subscriptionPrice: null },
    dates: { announcement: null, ex: null, record: null, effective: null, payment: null, subscriptionEnd: null, ...dates },
  });
  it('filed under publication, else the first known event date; missing dates stay missing', () => {
    expect(itemDate({ publishedAt: '2026-11-05T10:00:00Z', event: null })).toBe('2026-11-05');
    expect(itemDate({ publishedAt: null, event: event({ effective: '2026-11-20', ex: '2026-11-18' }) })).toBe('2026-11-18');
    expect(itemDate({ publishedAt: null, event: event({}) })).toBeNull();
  });
  it('the next event date within 30 days (not for a cancelled one); relevance: held > watched, reliable, upcoming, recent', () => {
    expect(upcomingDate(event({ ex: '2026-11-10', payment: '2026-11-30' }), '2026-11-07')).toBe('2026-11-10');
    expect(upcomingDate(event({ ex: '2026-12-30' }), '2026-11-07')).toBeNull();
    expect(upcomingDate(event({ ex: '2026-11-10' }, true), '2026-11-07')).toBeNull();
    const held = { stocks: [stock()], reliability: 'official_disclosure' as const, event: null, publishedAt: '2026-11-06T00:00:00Z' };
    expect(relevance(held, '2026-11-07')).toBe(30 + 25 + 5);
    expect(relevance({ ...held, stocks: [stock({ held: false })] }, '2026-11-07')).toBe(20 + 25 + 5);
    expect(relevance({ stocks: [stock()], reliability: 'user_recorded', event: event({ ex: '2026-11-10' }), publishedAt: null }, '2026-11-07')).toBe(30 + 5 + 10);
  });
});

describe('sentiment', () => {
  const day = (n: number) => `2026-11-0${n}T08:00:00Z`;
  it('too few distinct stories: insufficient, with the counts', () => {
    const s = sentiment([article('article-1', 'Profit rises', day(1)), article('article-2', 'Sales rise strongly', day(2))], '2026-11-01', '2026-11-07');
    expect(s).toMatchObject({ result: 'insufficient', stories: 2, positive: 2 });
    expect(MIN_SENTIMENT_STORIES).toBe(5);
  });
  it('each story once; headlines without a tone are not counted; positive / negative / mixed / neutral', () => {
    const pos = ['Profit rises', 'Revenue growth', 'Wins contract award', 'Record output', 'Expansion approved'].map((h, i) => article(`article-${i}`, h, day(i + 1)));
    const copies = pos.map((p, i) => ({ ...article(`article-c${i}`, p.headline!, day(i + 1)), storyKey: p.key }));
    const blank = article('article-b', 'Company holds meeting', day(3));
    const s = sentiment([...pos, ...copies, blank], '2026-11-01', '2026-11-07');
    expect(s).toMatchObject({ result: 'positive', stories: 5, positive: 5, negative: 0, unclassified: 1 });
    expect(s.contributors).toHaveLength(5);
    expect(s.byReliability).toEqual({ established_publisher: 5 });

    const neg = ['Profit falls', 'Shares drop', 'Losses widen', 'Rating downgraded', 'Trading halted'].map((h, i) => article(`article-n${i}`, h, day(i + 1)));
    expect(sentiment(neg, '2026-11-01', '2026-11-07').result).toBe('negative');
    expect(sentiment([...pos.slice(0, 3), ...neg.slice(0, 3)], '2026-11-01', '2026-11-07').result).toBe('mixed');
    const flat = [...pos.slice(0, 2), ...['Sales rise but costs fall', 'Profit up yet margins drop', 'Mixed: gains and losses'].map((h, i) => article(`article-m${i}`, h, day(i + 1)))];
    expect(sentiment(flat, '2026-11-01', '2026-11-07').result).toBe('neutral');
  });
  it('only the window counts; events are not news tone', () => {
    const old = ['Profit rises', 'Revenue growth', 'Wins contract award', 'Record output', 'Expansion approved'].map((h, i) => article(`article-${i}`, h, `2026-10-0${i + 1}T08:00:00Z`));
    expect(sentiment(old, '2026-11-01', '2026-11-07')).toMatchObject({ result: 'insufficient', stories: 0 });
  });
});
