import { describe, expect, it } from 'vitest';
import {
  EGX_REFERENCE,
  type IntelArticleMeta,
  type IntelItem,
  ambiguousNames,
  articleImpact,
  groupStories,
  integrityVerdict,
  isSportsHeadline,
  matchCompanies,
  parseFeedDate,
  relatedAcrossLanguages,
  resolveTicker,
  sentiment,
  titleScore,
  usableArticle,
  wallTimeToUtc,
  zoneOffsetMinutes,
} from '../src';

const syms = (h: string) => matchCompanies(h).map((m) => m.symbol);

describe('EGX company matching', () => {
  it('has the 277-company reference list', () => {
    expect(EGX_REFERENCE.companies).toBe(277);
  });

  it('matches English names, aliases and tickers, several per headline', () => {
    expect(syms('Palm Hills, Taaleem Management Services inaugurate Badya University')).toEqual(['PHDC', 'TALM']);
    expect(syms('EFG Hermes completes advisory on Banque du Caire’s IPO')).toEqual(['HRHO']);
    expect(syms('SAIB Bank delivers 50 modern fishing boats')).toEqual(['SAIB']);
    expect(matchCompanies('EFIC’s consolidated profits up 4.5% YoY')[0]).toMatchObject({ symbol: 'EFIC', via: 'ticker' });
    expect(syms('Orascom Development Egypt to raise capital to EGP 3.65B')).toEqual(['ORHD']);
  });

  it('matches Arabic names with spelling variants and attached prefixes', () => {
    expect(syms('إي اف جي هيرميس مستشار مالي لإي فاينانس في صفقة تمويلي')).toEqual(['EFIH', 'HRHO']);
    expect(syms('أبو ظبي الإسلامي مصر يحقق 11.5 مليار جنيه أرباحًا')).toEqual(['ADIB']);
    expect(syms('ارتفاع أرباح للبنك التجاري الدولي')).toEqual(['COMI']);
    expect(syms('وفوري تقفز بأرباحها إلى 1.6 مليار جنيه')).toEqual(['FWRY']);
    // ة/ه and ى/ي, hamza forms
    expect(syms('مدينه مصر تحقق مبيعات بقيمة 45.4 مليار')).toEqual(['MASR']);
    expect(syms('بى إنفستمنتس تستهدف تنويع استثماراتها')).toEqual(['BINV']);
    expect(syms('ابو قير للاسمده تحقق نموا')).toEqual(['ABUK']);
  });

  it('does not match ordinary words, regions or generic names', () => {
    expect(syms('Converted: Using AI to Reshape Digital Customer Acquisition in MENA')).toEqual([]);
    expect(syms('Elsewedy University of Technology launches Energy Engineering Technology Program')).toEqual([]);
    expect(syms('حنان الريحاني تستعرض تجربة السويدي التعليمية')).toEqual([]);
    expect(syms('Elsewedy Electric ranks among ENR’s top 250 contractors')).toEqual(['SWDY']);
    expect(syms('EAST AFRICA trade corridor opens')).toEqual([]);
    expect(syms('تعليم تصعد بأرباحها في 3 شهور')).toEqual([]);
  });

  it('ignores sports headlines, where clubs carry company names', () => {
    const h = 'ريمونتادا.. سيراميكا كليوباترا يتأهل لدور الـ16 في كأس مصر بالفوز على أبو قير للأسمدة 3-2';
    expect(isSportsHeadline(h)).toBe(true);
    expect(syms(h)).toEqual([]);
  });

  it('leaves names that fit several companies unmatched', () => {
    expect(syms('Orascom posts higher profits')).toEqual([]);
    expect(resolveTicker({ symbol: null, name: 'اوراسكم' })).toEqual({ symbol: null, reason: 'ambiguous', candidates: ['OIH', 'ORAS', 'ORHD'] });
    expect([...ambiguousNames().keys()]).toContain('gb corp');
  });

  it('resolves your stocks by their own symbol, else by an unambiguous name', () => {
    expect(resolveTicker({ symbol: 'TALM', name: 'تعليم' })).toEqual({ symbol: 'TALM', via: 'symbol' });
    expect(resolveTicker({ symbol: null, name: 'cib' })).toEqual({ symbol: 'COMI', via: 'name' });
    expect(resolveTicker({ symbol: null, name: 'مدينه مصر' })).toEqual({ symbol: 'MASR', via: 'name' });
    expect(resolveTicker({ symbol: 'ZZZZ', name: 'Unknown Co' })).toMatchObject({ symbol: null, reason: 'unknown' });
  });

  it('precision and recall on a reviewed sample of real headlines (Step E.1)', () => {
    // [headline, expected tickers] — reviewed by hand; includes the false positives found in Step E.1.
    const sample: [string, string[]][] = [
      ['NBE, Banque Misr, CIB raise returns on variable-rate certificates after CBE rate hike', ['COMI']],
      ['ADIB Egypt’s consolidated profits leap 22.6% YoY in 9 months', ['ADIB']],
      ['Madinet Masr records EGP 45.4B in new sales for January-September 2026', ['MASR']],
      ['SODIC posts EGP 1.28B consolidated profits in 9 months', ['OCDI']],
      ['TMG Holding signs EGP 11T agreements for 4 mixed-use projects in Egypt', ['TMGH']],
      ['Telecom Egypt’s consolidated profits leap 46.7% YoY in H1 2026', ['ETEL']],
      ['Qalaa Holdings’ EGM reviews plans to raise stakes in ERC, TAQA Arabia', ['CCAP', 'TAQA']],
      ['Al Ahly Capital to acquire Elsewedy Education’s 40% stake in CIRA subsidiary', ['CIRA']],
      ['Minapharm swings to EGP 102M standalone profit in H1 2026', ['MIPH']],
      ['Egytrans postpones shareholder vote on voluntary EGX delisting', ['ETRS']],
      ['Misr El-Gedida’s profits leap 100% YoY in 9 months', ['HELI']],
      ['Converted: Using AI to Reshape Digital Customer Acquisition in MENA', []],
      ['ExxonMobil Egypt partners with Elsewedy University of Technology', []],
      ['Gold prices fall on November 1', []],
      ['CIB يرفع عائد الشهادات متغيرة العائد إلى 20.25%', ['COMI']],
      ['طلعت مصطفى توقع اتفاقًا مع الحكومة لتطوير 4 مشروعات', ['TMGH']],
      ['المصرية للاتصالات تنتقل إلى شريحة الشركات المتوسطة', ['ETEL']],
      ['سبيد ميديكال تقرر زيادة رأس المال', ['SPMD']],
      ['البورصة تقر قيد أسهم زيادة رأس مال إم إم جروب', ['MTIE']],
      ['ايجيترانس توافق على النظر في الشطب الاختياري من البورصة', ['ETRS']],
      ['أخر حق لمشتري سهم ابن سينا في توزيع الكوبون النقدي', ['ISPH']],
      ['سبأ الدولية تقلص أرباحها بنهاية سبتمبر 2026', ['SIPC']],
      ['جامعة السويدي للتكنولوجيا تبرم شراكات استراتيجية', []],
      // Step E.2 live review (first scheduled refresh): misses now covered, and look-alikes that must stay unmatched.
      ['مطاحن ومخابز الإسكندرية توزع كوبونًا نقديًا بقيمة 60 قرشًا للسهم', ['AFMC']],
      ['القاهرة للأدوية توزع كوبونا نقديا بقيمة 22 جنيها للسهم', ['CPCI']],
      ['قناة السويس لتوطين التكنولوجيا ترتفع بأرباحها بنهاية أغسطس 2026', ['SCTS']],
      ['عميل يرفع حصته في كريستمارك للمقاولات إلى 3.06%', ['CRST']],
      ['الوادي العالمية تتحول للخسارة بنهاية سبتمبر 2026', ['ELWA']],
      ['El Wadi incurs EGP 4.8M losses in 9 months', ['ELWA']],
      ['EMPC’s consolidated profits jump 57% YoY in first 9 months of 2026', ['MPRC']],
      ['Korra Energi concludes capital hike subscription with 99.8% coverage rate', ['KORA']],
      ['الحديد والصلب للمناجم والمحاجر توزع كوبونا نقديا بقيمة 35 قرشا للسهم', ['ISMQ']],
      ['Emirates NBD Egypt joins $265m syndicated financing for ADD Properties', []],
      ['اقتصادية قناة السويس تستهدف تعزيز التعاون مع بنك التنمية الصيني', []],
      ['أبوظبي الأول مصر وجمعية الأورمان يطلقان المرحلة الثالثة', []],
      ['البورصة تواصل الصعود بختام تعاملات الخميس', []],
    ];
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const [h, want] of sample) {
      const got = syms(h);
      tp += got.filter((s) => want.includes(s)).length;
      fp += got.filter((s) => !want.includes(s)).length;
      fn += want.filter((s) => !got.includes(s)).length;
    }
    expect(fp).toBe(0);
    expect(tp / (tp + fn)).toBeGreaterThanOrEqual(0.95);
  });

  it('held-out sample (Step E.3): stories first checked 19:40–19:53 UTC, reviewed by hand, never used for tuning before', () => {
    // Before the E.3 aliases this sample measured precision 26/26 and recall 26/46 (56.5%). The aliases
    // below were added FROM these misses, so this test guards them; it is no longer an unbiased measure.
    const sample: [string, string[]][] = [
      // Matched before (all correct).
      ['جهينة ترفع أسعار لبن بخيره إلى 44 جنيهًا للكيلو بدءًا من 8 نوفمبر', ['JUFO']],
      ['EBank يقود توجه جديد لدعم الشركات الصغيرة والمتوسطة', ['EXPA']],
      ['أبو ظبي الإسلامي مصر يحقق 11.5 مليار جنيه أرباحًا بنهاية سبتمبر 2026', ['ADIB']],
      ['إي اف جي هيرميس تتم دورها الاستشاري بالطرح العام الأولي لبنك القاهرة', ['HRHO']],
      ['بى إنفستمنتس تستهدف تنويع استثماراتها بصفقات جديدة في 2027', ['BINV']],
      ['أموك تضاعف أرباحها وتحقق 3.474 مليار جنيه بنهاية سبتمبر 2026', ['AMOC']],
      ['%103 نموًا بأرباح أبو قير للأسمدة في تسعة أشهر', ['ABUK']],
      ['كيما تتحول إلى الخسارة بنهاية سبتمبر', ['EGCH']],
      ['North Cairo Mills’ profits leap 151% YoY in 3 months', ['MILS']],
      ['Arab Pharmaceuticals’ Q1 FY2026/27 profits shrink 54% YoY', ['ADCI']],
      ['Middle Egypt Flour Mills’ Q1 FY2026/27 profits rise 4.4% YoY', ['CEFM']],
      ['Tawasoa for Factoring secures EGP 30M loan from MSMEDA to finance SMEs', ['TWSA']],
      ['Orascom Construction expects to complete OCI combination in December', ['ORAS']],
      // Missed before; covered by the E.3 aliases.
      ['النصر للأعمال المدنية تحقق 1.6 مليون جنيه بنهاية سبتمبر 2026', ['NCCW']],
      ['البورصة تقر قيد زيادة رأسمال وادي كوم أمبو إلى 42 مليون جنيه عبر أسهم مجانية', ['WKOL']],
      ['أوراسكوم كونستراكشون تبحث زيادة رأس مالها إلى 207.4 مليون دولار', ['ORAS']],
      ['الإسكندرية للحاويات ترتفع بأرباحها إلى 5.7 مليار جنيه بنهاية سبتمبر 2026', ['ALCN']],
      ['ماستركارد وEBank تعززان تعاونهما الاستراتيجي لتسريع نمو المدفوعات الرقمية بمصر', ['EXPA']],
      ['مصر لصناعة الكيماويات ترتفع بأرباحها بنهاية سبتمبر 2026', ['MICH']],
      ['مطاحن مصر العليا تحقق 48.5 مليون جنيه أرباحا مستقلة بنهاية سبتمبر 2026', ['UEFM']],
      ['العربية للأدوية تحقق 28.222 مليون جنيه بنهاية سبتمبر 2026', ['ADCI']],
      ['مطاحن ومخابز شمال القاهرة تضاعف أرباحها بنهاية سبتمبر 2026', ['MILS']],
      ['ركاز القابضة تفاقم خسائرها بنهاية سبتمبر 2026', ['RKAZ']],
      ['ممفيس للأدوية تحقق 158.12 مليون جنيه بنهاية سبتمبر 2026', ['MPCI']],
      ['توسع للتخصيم تحصل على تمويل بقيمة 30 مليون جنيه من جهاز تنمية المشروعات', ['TWSA']],
      ['القناة للتوكيلات الملاحية تقرر توزيع كوبون نقدي على المساهمين', ['CSAG']],
      ['صعود بأرباح المالية والصناعية المصرية المستقلة بنهاية سبتمبر', ['EFIC']],
      ['مصر للفنادق ترتفع بأرباحها بنهاية سبتمبر', ['MHOT']],
      ['أخر موعد لمستحق سهم مطاحن شرق الدلتا في التوزيع النقدي', ['EDFM']],
      ['Rekaz Holding turns to losses in first 9 months of 2026', ['RKAZ']],
      ['Upper Egypt Mills posts 5.6% YoY increase in Q1 FY2026/27 standalone profits', ['UEFM']],
      ['Memphis Pharmaceutical logs EGP 158.12M profits in 3 months', ['MPCI']],
      ['Sabaa Pharmaceutical’s profits drop 84% YoY in 9 months', ['SIPC']],
      // Must stay unmatched: not listed in the reference list, ambiguous, or not a company.
      ['200 مليون دولار استثمارات التمويل الدولية والأوروبي للإعمار في طرح بنك القاهرة', []],
      ['الأهلي ومصر يعدلان عوائد الشهادات المتغيرة بعد قرار المركزي', []],
      ['شل للزيوت مصر توسّع حضورها في سوق مركبات الطاقة الجديدة', []],
      ['العالمية للاستثمار تحقق 3.4 مليون جنيه أرباحًا بنهاية سبتمبر 2026', []],
      ['مصر لتأمينات الحياة توقع شراكة استراتيجية مع الأهلي لمدة 4 مواسم', []],
      ['Banque du Caire completes 45% share offering for EGP 36.37B', []],
      ['أوراسكوم تحقق أرباحًا قياسية', []], // three listed Orascom companies
      ['TAQA Petroleum expands its fuel station network', []], // the bare ticker is also Abu Dhabi's TAQA
      ['Qalaa Holdings’ EGM reviews plans to raise stakes in ERC, TAQA Arabia', ['CCAP', 'TAQA']],
    ];
    for (const [h, want] of sample) expect(syms(h), h).toEqual(want);
  });
});

describe('headline-to-link integrity', () => {
  const reached = { reached: true, onSourceSite: true, idChanged: false };

  it('accepts the same story under a rewritten title (publisher name ignored)', () => {
    const v = integrityVerdict('MSMEDA, EIB back $130M Tanmiya Capital Fund II to boost Egypt’s entrepreneurship ecosystem', { ...reached, ogTitle: 'Arab Finance - Tanmiya Capital fund for Egyptian businesses', title: null }, ['Arab Finance']);
    expect(v.status).toBe('verified_match');
    // Arabic plurals (سعر/أسعار, سبيكة/سبائك) leave one shared word: not proven another article → unverifiable, not mismatch.
    expect(integrityVerdict('كم يبلغ سعر سبيكة الفضة اليوم في مصر؟', { ...reached, ogTitle: 'أسعار سبائك الفضة اليوم السبت 7-11-2026 في السوق المحلي | مصراوي', title: null }).status).toBe('unverifiable');
    expect(integrityVerdict('السيسي يتفقد مركبات مصنعة محليا ويوجه بتحقيق الاكتفاء الذاتي في تصنيع المعدات العسكرية', { ...reached, ogTitle: 'الرئيس السيسي يوجه بتحقيق الاكتفاء الذاتي في تصنيع المركبات والمعدات العسكرية | المصري اليوم', title: null }).status).toBe('likely_match');
  });

  it('flags an unrelated destination (the Mubasher cases) as a mismatch', () => {
    for (const [feed, dest] of [
      ['Atlantica Holdings raises stake in Speed Medical to 15%', 'Initial Unaudited Preliminary Financials for the Period ended on 30 Jun 2022'],
      ['Pachin receives non-binding takeover offer from industrial investment firm', 'Distribution of Cash Dividends'],
      ['Egypt raises fuel prices for Q3-22', 'EIBANK – Opens the nominations for BOD membership'],
    ] as const) {
      expect(integrityVerdict(feed, { ...reached, ogTitle: dest, title: `${dest} | Mubasher Info` }, ['Mubasher']).status).toBe('mismatch');
    }
  });

  it('a redirect to another article id is a mismatch; unreachable, offsite or untitled pages are unverifiable', () => {
    expect(integrityVerdict('Fawry records revenues', { ...reached, idChanged: true, ogTitle: 'Fawry records revenues', title: null }).status).toBe('mismatch');
    expect(integrityVerdict('x y z', { reached: false, onSourceSite: true, idChanged: false, ogTitle: null, title: null }).status).toBe('unverifiable');
    expect(integrityVerdict('Fawry records revenues', { reached: true, onSourceSite: false, idChanged: false, ogTitle: 'Fawry records revenues', title: null }).status).toBe('unverifiable');
    expect(integrityVerdict('Fawry records revenues', { ...reached, ogTitle: null, title: null }).status).toBe('unverifiable');
    expect(integrityVerdict('Fawry records revenues in Q1', { ...reached, ogTitle: 'Home', title: null }).status).toBe('unverifiable');
    expect(titleScore('Fawry records revenues', 'Fawry records revenues | Site')).toBe(1);
  });
});

describe('news times', () => {
  it('reads only zoned, plausible feed dates', () => {
    expect(parseFeedDate('Thu, 05 Nov 2026 14:43:21 +0000')).toBe('2026-11-05T14:43:21.000Z');
    expect(parseFeedDate('2026-11-07T09:00:00+02:00')).toBe('2026-11-07T07:00:00.000Z');
    expect(parseFeedDate('Sat, 07 Nov 2026 18:30:45 GMT')).toBe('2026-11-07T18:30:45.000Z');
    expect(parseFeedDate('2026-11-07 09:00')).toBeNull(); // no zone: not guessed
    expect(parseFeedDate('Sat, 16 Oct 2252 02:23:16 GMT')).toBeNull(); // the Mubasher year-2252 item
    expect(parseFeedDate('')).toBeNull();
    expect(parseFeedDate('not a date Z')).toBeNull();
  });

  it('reads Al Mal sitemap times as Cairo wall clock with the zone rules (winter +2, summer +3)', () => {
    // Verified against the articles' own article:published_time (16:06:39+02:00, 12:08:43+02:00).
    expect(wallTimeToUtc('2026-11-07T16:06:39Z')).toBe('2026-11-07T14:06:39.000Z');
    expect(wallTimeToUtc('2026-11-07T12:08:43Z')).toBe('2026-11-07T10:08:43.000Z');
    expect(wallTimeToUtc('2026-07-15T12:00:00Z')).toBe('2026-07-15T09:00:00.000Z');
    expect(wallTimeToUtc('2026-01-15T12:00:00')).toBe('2026-01-15T10:00:00.000Z');
    expect(zoneOffsetMinutes(Date.parse('2026-07-15T09:00:00Z'), 'Africa/Cairo')).toBe(180);
    expect(zoneOffsetMinutes(Date.parse('2026-11-07T14:00:00Z'), 'Africa/Cairo')).toBe(120);
    expect(wallTimeToUtc('2026-13-01T00:00:00')).toBeNull();
    expect(wallTimeToUtc('nonsense')).toBeNull();
  });

  it('handles the DST changes by the zone database, not a fixed offset', () => {
    // Around the October change the offset drops from +3 to +2; each side converts with its own offset.
    const before = wallTimeToUtc('2026-10-29T20:00:00')!;
    const after = wallTimeToUtc('2026-10-30T02:00:00')!;
    expect(zoneOffsetMinutes(Date.parse(before), 'Africa/Cairo')).toBe(180);
    expect(zoneOffsetMinutes(Date.parse(after), 'Africa/Cairo')).toBe(120);
    expect(Date.parse(after) - Date.parse(before)).toBe(7 * 3_600_000);
    // Spring change (last Friday of April): a time well after it is +3.
    expect(zoneOffsetMinutes(Date.parse(wallTimeToUtc('2026-05-01T12:00:00')!), 'Africa/Cairo')).toBe(180);
  });

  it('the exact transition hours of 2026 (Egypt: 24 Apr 00:00 → 01:00; 29 Oct 24:00 → 23:00)', () => {
    // Spring: 23:30 is still winter (+2); 00:30 does not exist and moves forward by the gap; 01:30 is summer (+3).
    expect(wallTimeToUtc('2026-04-23T23:30:00')).toBe('2026-04-23T21:30:00.000Z');
    expect(wallTimeToUtc('2026-04-24T00:30:00')).toBe('2026-04-23T22:30:00.000Z');
    expect(wallTimeToUtc('2026-04-24T01:30:00')).toBe('2026-04-23T22:30:00.000Z');
    // Autumn: 22:30 is summer (+3); 23:30 happens twice and the second (winter, +2) is used; 00:30 is winter.
    expect(wallTimeToUtc('2026-10-29T22:30:00')).toBe('2026-10-29T19:30:00.000Z');
    expect(wallTimeToUtc('2026-10-29T23:30:00')).toBe('2026-10-29T21:30:00.000Z');
    expect(wallTimeToUtc('2026-10-30T00:30:00')).toBe('2026-10-29T22:30:00.000Z');
    // A feed time with its own offset is never shifted again, either side of a change.
    expect(parseFeedDate('2026-04-24T01:30:00+03:00')).toBe('2026-04-23T22:30:00.000Z');
    expect(parseFeedDate('2026-10-29T23:30:00+02:00')).toBe('2026-10-29T21:30:00.000Z');
  });
});

describe('stories from connected sources', () => {
  const meta = (over: Partial<IntelArticleMeta> = {}): IntelArticleMeta => ({ sourceId: 'arabfinance_en', language: 'en', timeKind: 'publisher', integrity: 'verified_match', finalUrl: null, checkedAt: null, companies: [], related: [], ...over });
  const item = (key: string, headline: string, publishedAt: string, a: Partial<IntelArticleMeta> = {}, over: Partial<IntelItem> = {}): IntelItem => ({
    key,
    kind: 'article',
    category: 'market',
    eventType: null,
    headline,
    publisher: 'x',
    url: `https://x.example/${key}`,
    publishedAt,
    retrievedAt: publishedAt,
    event: null,
    reliability: 'established_publisher',
    stocks: [],
    impact: articleImpact(headline, 'established_publisher'),
    storyKey: key,
    similar: 0,
    relevance: 0,
    article: meta(a),
    ...over,
  });

  it('groups same-wording reports from two sources even without a stock of yours', () => {
    const g = groupStories([
      item('article-1', 'محافظ بورسعيد يتفقد أعمال إنشاء المرحلة الثانية من كورنيش قناة الاتصال', '2026-11-07T10:00:00Z', { sourceId: 'almal_ar', language: 'ar' }),
      item('article-2', 'محافظ بورسعيد يتفقد أعمال إنشاء المرحلة الثانية من كورنيش قناة الاتصال', '2026-11-07T11:00:00Z', { sourceId: 'elbalad', language: 'ar' }),
    ]);
    expect(g.get('article-2')!.storyKey).toBe(g.get('article-1')!.storyKey);
  });

  it('never merges different stories because they name the same company', () => {
    const fawry = [{ symbol: 'FWRY', name: 'Fawry', via: 'alias' as const, evidence: 'Fawry' }];
    const s = { assetId: 9, name: 'Fawry', symbol: 'FWRY', portfolioId: 1, portfolioName: 'P', held: true, signals: [] };
    const g = groupStories([
      item('article-1', 'Fawry records EGP 2.4bn consolidated revenues in Q1-26', '2026-11-05T10:00:00Z', { companies: fawry }, { stocks: [s] }),
      item('article-2', 'Fawry signs partnership with Al-Futtaim for digital commerce', '2026-11-05T12:00:00Z', { companies: fawry }, { stocks: [s] }),
    ]);
    expect(g.get('article-1')!.storyKey).not.toBe(g.get('article-2')!.storyKey);
  });

  it('links Arabic and English versions as related (not merged): same companies, event type, within 24 h', () => {
    const hrho = [{ symbol: 'HRHO', name: 'EFG Holding', via: 'alias' as const, evidence: 'EFG Hermes' }];
    const rel = relatedAcrossLanguages([
      item('article-1', 'EFG Hermes completes advisory on Banque du Caire’s IPO', '2026-11-05T10:16:00Z', { companies: hrho }),
      item('article-2', 'إي اف جي هيرميس تتم دورها الاستشاري بالطرح العام الأولي لبنك القاهرة', '2026-11-05T10:00:00Z', { language: 'ar', sourceId: 'arabfinance_ar', companies: hrho }),
      item('article-3', 'EFG Hermes launches retail algorithmic trading platform', '2026-11-08T10:00:00Z', { companies: hrho }),
    ]);
    expect(rel.get('article-1')).toEqual(['article-2']);
    expect(rel.get('article-3')).toBeUndefined();
    const g = groupStories([item('article-1', 'EFG Hermes completes advisory', '2026-11-05T10:16:00Z'), item('article-2', 'إي اف جي هيرميس تتم دورها', '2026-11-05T10:00:00Z', { language: 'ar' })]);
    expect(g.get('article-1')!.storyKey).not.toBe(g.get('article-2')!.storyKey);
  });

  it('mismatched and unverifiable stories never count for sentiment or grouping', () => {
    const neg = (k: string, integrity: IntelArticleMeta['integrity']) => item(k, `Company ${k} shares fall after losses and warning`, '2026-11-05T10:00:00Z', { integrity });
    expect(usableArticle(neg('a', 'mismatch'))).toBe(false);
    expect(usableArticle(neg('a', 'likely_match'))).toBe(true);
    const items = ['1', '2', '3', '4', '5', '6'].map((k) => neg(`article-${k}`, k === '1' ? 'verified_match' : 'mismatch'));
    expect(sentiment(items, '2026-11-01', '2026-11-07').stories).toBe(1);
    const unverified = ['1', '2', '3', '4', '5'].map((k) => neg(`article-${k}`, 'unverifiable'));
    expect(sentiment(unverified, '2026-11-01', '2026-11-07').result).toBe('insufficient');
  });
});
