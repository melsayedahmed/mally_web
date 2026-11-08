/**
 * News search (Step E.3): Arabic and English company names and aliases,
 * tickers, full and partial headlines in both languages, Arabic spelling
 * variants, and the rule that an unusable story is found by its own words only.
 */
import { describe, expect, it } from 'vitest';
import { NEWS_SEARCH_MAX, type NewsSearchable, matchesNewsQuery, parseNewsQuery, searchCompanySymbols } from '../src/investments/news-search';

const COMI = { symbol: 'COMI', name: 'Commercial International Bank-Egypt (CIB)' };
const FWRY = { symbol: 'FWRY', name: 'Fawry For Banking Technology And Electronic Payment' };

// A usable English story assigned to COMI, a usable Arabic story assigned to FWRY,
// an unchecked Arabic story naming COMI (no company assigned), and a market story.
const enCib: NewsSearchable = { text: 'CIB raises returns on its certificates of deposit', companies: [COMI], stocks: [] };
const arFawry: NewsSearchable = { text: 'فوري تحقق أرباحًا بقيمة 2.4 مليار جنيه في الربع الأول', companies: [FWRY], stocks: [] };
const arUnchecked: NewsSearchable = { text: 'البنك التجاري الدولي يرفع العائد على الشهادات', companies: [], stocks: [] };
const arMarket: NewsSearchable = { text: 'البورصة المصرية تربح 99 مليار جنيه بنهاية تعاملات الأسبوع', companies: [], stocks: [] };
const all = { enCib, arFawry, arUnchecked, arMarket };
const find = (q: string) => Object.entries(all).filter(([, i]) => matchesNewsQuery(i, parseNewsQuery(q))).map(([k]) => k).sort();

describe('news search', () => {
  it('an empty or blank query matches everything', () => {
    expect(find('')).toEqual(Object.keys(all).sort());
    expect(find('   ')).toEqual(Object.keys(all).sort());
    expect(parseNewsQuery(null).terms).toEqual([]);
  });

  it('ticker: any case, whole or started', () => {
    expect(find('COMI')).toEqual(['enCib']);
    expect(find('comi')).toEqual(['enCib']);
    expect(find('FWRY')).toEqual(['arFawry']);
    expect(searchCompanySymbols('FWR')).toContain('FWRY');
  });

  it('English company name and alias, whole or in part, finds the company’s stories in either language', () => {
    expect(find('Commercial International Bank')).toEqual(['enCib']);
    expect(find('commercial international')).toEqual(['enCib']);
    expect(find('Fawry')).toEqual(['arFawry']); // English name → the Arabic story assigned to FWRY
    expect(find('Fawry for banking')).toEqual(['arFawry']);
  });

  it('Arabic company name and alias, whole or in part, with spelling variants', () => {
    expect(find('التجاري الدولي')).toEqual(['arUnchecked', 'enCib']); // the English story by its company, the Arabic one by its words
    expect(find('البنك التجاري الدولي')).toEqual(['arUnchecked', 'enCib']);
    expect(find('فوري')).toEqual(['arFawry']);
    // Hamza and taa marbuta written differently from the headline.
    expect(find('البورصه المصريه')).toEqual(['arMarket']);
    expect(find('ارباحا')).toEqual(['arFawry']);
    // Diacritics and tatweel in the query.
    expect(find('البُورصـة')).toEqual(['arMarket']);
  });

  it('full and partial English headlines, any case and word order', () => {
    expect(find('CIB raises returns on its certificates of deposit')).toEqual(['enCib']);
    expect(find('raises returns')).toEqual(['enCib']);
    expect(find('CERTIFICATES cib')).toEqual(['enCib']);
    expect(find('certif')).toEqual(['enCib']);
    expect(find('raises returns on bonds')).toEqual([]); // every word must be there
  });

  it('full and partial Arabic headlines', () => {
    expect(find('البورصة المصرية تربح 99 مليار جنيه بنهاية تعاملات الأسبوع')).toEqual(['arMarket']);
    expect(find('99 مليار')).toEqual(['arMarket']);
    expect(find('مليار جنيه')).toEqual(['arFawry', 'arMarket']);
    expect(find('تعاملات')).toEqual(['arMarket']);
  });

  it('an unchecked story is found by its own words, never by a company it may be about', () => {
    // "COMI" finds only the story assigned to COMI, not the unchecked Arabic one naming the bank.
    expect(find('COMI')).not.toContain('arUnchecked');
    expect(find('CIB')).toEqual(['enCib']);
  });

  it('your stock’s own name and symbol', () => {
    const mine: NewsSearchable = { text: 'Quarterly results', companies: [], stocks: [{ name: 'سهمي الخاص', symbol: 'ABCD' }] };
    expect(matchesNewsQuery(mine, parseNewsQuery('سهمي'))).toBe(true);
    expect(matchesNewsQuery(mine, parseNewsQuery('abcd'))).toBe(true);
  });

  it('an ambiguous name (Orascom) names every company it could be — a search shows each, nothing is assigned', () => {
    expect(searchCompanySymbols('اوراسكم')).toEqual(expect.arrayContaining(['OIH', 'ORAS', 'ORHD']));
    expect(searchCompanySymbols('Orascom')).toEqual(expect.arrayContaining(['OIH', 'ORAS', 'ORHD']));
  });

  it('short or punctuation-only queries name no company; a long query is cut, not rejected', () => {
    expect(searchCompanySymbols('c')).toEqual([]);
    expect(searchCompanySymbols('!!')).toEqual([]);
    expect(parseNewsQuery('؟!').terms).toEqual([]);
    expect(parseNewsQuery(`raises ${'x'.repeat(500)}`).terms.join(' ').length).toBeLessThanOrEqual(NEWS_SEARCH_MAX);
  });
});
