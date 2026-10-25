import { describe, expect, it } from 'vitest';
import { MAX_RELEASE_NOTES, categorize, cleanText, commitsSince, notesFromCommit, releaseNotes } from '../src/release-notes';
import { localizeUpdate } from '../src/updates';

const TRAILER = '\n\nCo-Authored-By: Someone <someone@example.com>';

describe('notes from a commit', () => {
  it('a commit whose bullets are all "Topic: …" gives one note per topic, without technical details', () => {
    const notes = notesFromCommit(
      `Wallet order, Gold & Silver\n\n- Wallets: drag a card before or after any other card; the order is saved\n  per account (0075).\n- Gold & Silver: silver pieces with their own fineness. 0076 adds a metal column defaulting to gold.${TRAILER}`,
    );
    expect(notes).toEqual([
      { title: 'Wallets', body: 'Drag a card before or after any other card; the order is saved per account.', category: 'feature', titleAr: null, bodyAr: null },
      { title: 'Gold & Silver', body: 'Silver pieces with their own fineness.', category: 'feature', titleAr: null, bodyAr: null },
    ]);
  });

  it('otherwise one note: the subject and the first point', () => {
    const [n, ...rest] = notesFromCommit(`Delete credit cards without losing their history or their debt\n\n- Every card can be deleted; its expenses stay.\n- Debts keep counting.${TRAILER}`);
    expect(rest).toEqual([]);
    expect(n).toEqual({ title: 'Delete credit cards without losing their history or their debt', body: 'Every card can be deleted; its expenses stay.', category: 'financial', titleAr: null, bodyAr: null });
    // No body: the subject is the description too.
    expect(notesFromCommit('Add a monthly savings chart')).toEqual([{ title: 'Add a monthly savings chart', body: 'Add a monthly savings chart.', category: 'feature', titleAr: null, bodyAr: null }]);
    // A "Section:" heading is skipped.
    expect(notesFromCommit('Card corrections\n\nCorrections (migration 0072):\n\nCancel any active plan.')[0]!.body).toBe('Cancel any active plan.');
  });

  it('internal work is left out', () => {
    for (const m of [
      'Card tests: scenario records are entered on their own dates',
      'Refactor the gold service',
      'chore: bump vite',
      'test(api): cover silver',
      'ci: cache npm',
      'docs: README',
      'Merge branch main',
      'Bump fastify from 5.1 to 5.2',
      'Update dependencies',
      'Fix typo',
    ]) {
      expect(notesFromCommit(m), m).toEqual([]);
    }
  });

  it('conventional prefixes pick the category and are removed', () => {
    expect(notesFromCommit('fix: totals on the dashboard')[0]).toMatchObject({ title: 'Totals on the dashboard', category: 'fix' });
    expect(notesFromCommit('perf(web): faster wallet list')[0]).toMatchObject({ title: 'Faster wallet list', category: 'improvement' });
    expect(notesFromCommit('security: shorter sessions')[0]!.category).toBe('security');
  });

  it('anything that looks like a credential drops the whole note', () => {
    for (const m of [
      'Connect the AI provider\n\nUses key sk-ant-abcdefghijklmnop1234.',
      'Database\n\nDATABASE_URL=postgres://u:p@host/db',
      'Mail\n\nSends with postgres://admin:hunter2@db.example.com/pfm',
      'Token\n\nghp_abcdefghijklmnopqrstuvwxyz0123456789',
    ]) {
      expect(notesFromCommit(m), m).toEqual([]);
    }
  });

  it('categories', () => {
    expect(categorize('Stronger password rules')).toBe('security');
    expect(categorize('Privacy page', null, 'Privacy page')).toBe('feature');
    expect(categorize('Wrong totals no longer shown')).toBe('fix');
    expect(categorize('Zakat on savings')).toBe('financial');
    expect(categorize('Clearer reports')).toBe('improvement');
    expect(categorize('Add silver')).toBe('feature');
  });

  it('cleanText removes code, paths, commit ids and build sentences', () => {
    expect(cleanText('Shown on the page (see `apps/web/src/x.tsx`) in apps/api/src/y.ts. Migration 0078 adds a table. Faster, fixed in 471930d.')).toBe('Shown on the page. Faster, fixed.');
    expect(cleanText('Balances stay (row lock; a repeat is refused), all good')).toBe('Balances stay, all good');
  });
});

describe('Arabic', () => {
  it('a "بالعربية:" section gives each note, in order, its Arabic title and description', () => {
    const notes = notesFromCommit(
      `Wallet order, Gold & Silver\n\n- Wallets: drag cards into any order.\n- Gold & Silver: silver beside gold.\n\nبالعربية:\n- المحافظ: اسحب البطاقات لترتيبها (0075).\n- الذهب والفضة: الفضة بجانب الذهب.\n\nCo-Authored-By: X <x@example.com>`,
    );
    expect(notes.map((n) => [n.title, n.titleAr, n.bodyAr])).toEqual([
      ['Wallets', 'المحافظ', 'اسحب البطاقات لترتيبها.'],
      ['Gold & Silver', 'الذهب والفضة', 'الفضة بجانب الذهب.'],
    ]);
    // The Arabic section is never part of the English description.
    expect(notes[1]!.body).toBe('Silver beside gold.');
  });

  it('one note per commit takes the first Arabic bullet; a missing or malformed one leaves Arabic empty', () => {
    expect(notesFromCommit('Add reports\n\nMonthly reports.\n\nبالعربية:\n- التقارير: تقارير شهرية.')[0]).toMatchObject({ titleAr: 'التقارير', bodyAr: 'تقارير شهرية.' });
    expect(notesFromCommit('Add reports\n\nMonthly reports.')[0]).toMatchObject({ titleAr: null, bodyAr: null });
    expect(notesFromCommit('Add reports\n\nMonthly reports.\n\nبالعربية:\n- تقارير شهرية بلا عنوان')[0]).toMatchObject({ titleAr: null, bodyAr: null });
    // Two topics, one Arabic bullet: the second note has no Arabic.
    const two = notesFromCommit('X\n\n- Wallets: cards in any order.\n- Reports: monthly reports.\n\nبالعربية:\n- المحافظ: الترتيب.');
    expect(two.map((n) => n.titleAr)).toEqual(['المحافظ', null]);
  });

  it('a credential in the Arabic text drops only the Arabic text', () => {
    const [n] = notesFromCommit('Add reports\n\nMonthly reports.\n\nبالعربية:\n- التقارير: المفتاح sk-ant-abcdefghijklmnop1234');
    expect(n).toMatchObject({ title: 'Add reports', titleAr: null, bodyAr: null });
  });
});

describe('the text shown in each language', () => {
  const base = { title: 'Original', body: 'Original body', titleEn: null, bodyEn: null, titleAr: null, bodyAr: null };
  it("the app language's text, else the other language's, else the original", () => {
    const both = { ...base, titleEn: 'Wallets', bodyEn: 'Order.', titleAr: 'المحافظ', bodyAr: 'الترتيب.' };
    expect(localizeUpdate(both, 'en')).toEqual({ title: 'Wallets', body: 'Order.', lang: 'en' });
    expect(localizeUpdate(both, 'ar')).toEqual({ title: 'المحافظ', body: 'الترتيب.', lang: 'ar' });
    const english = { ...base, titleEn: 'Wallets', bodyEn: 'Order.' };
    expect(localizeUpdate(english, 'ar')).toEqual({ title: 'Wallets', body: 'Order.', lang: 'en' });
    expect(localizeUpdate({ ...base, titleAr: 'المحافظ', bodyAr: 'الترتيب.' }, 'en')).toEqual({ title: 'المحافظ', body: 'الترتيب.', lang: 'ar' });
    // An update from before translations: its original text in both languages.
    expect(localizeUpdate(base, 'en')).toEqual({ title: 'Original', body: 'Original body', lang: null });
    expect(localizeUpdate(base, 'ar')).toEqual({ title: 'Original', body: 'Original body', lang: null });
    // Half a translation is not used.
    expect(localizeUpdate({ ...base, titleAr: 'المحافظ' }, 'ar').title).toBe('Original');
  });
});

describe('a release', () => {
  const c = (sha: string, message: string) => ({ sha: sha.padEnd(40, '0'), message });
  const commits = [c('ccc', 'Add silver'), c('bbb', 'Fix wallet totals'), c('aaa', 'Add budgets')];

  it('covers the commits since the previous release; the first release only its own commit; a shallow clone all it has', () => {
    expect(commitsSince(commits, 'bbb'.padEnd(40, '0')).map((x) => x.message)).toEqual(['Add silver']);
    expect(commitsSince(commits, 'aaa0000').map((x) => x.message)).toEqual(['Add silver', 'Fix wallet totals']);
    expect(commitsSince(commits, null).map((x) => x.message)).toEqual(['Add silver']);
    expect(commitsSince(commits, 'fff'.padEnd(40, '0'))).toHaveLength(3);
    expect(commitsSince(commits, 'ccc'.padEnd(40, '0'))).toEqual([]);
  });

  it('no repeated titles, at most MAX_RELEASE_NOTES', () => {
    expect(releaseNotes([c('b', 'Add silver'), c('a', 'add silver')])).toHaveLength(1);
    const many = Array.from({ length: 20 }, (_, i) => c(String(i), `Add feature number ${i}`));
    expect(releaseNotes(many)).toHaveLength(MAX_RELEASE_NOTES);
  });

  it('long text is cut at a sentence or a word', () => {
    const [n] = notesFromCommit(`${'Long title word '.repeat(10)}\n\n${'A sentence about the change. '.repeat(30)}`);
    expect(n!.title.length).toBeLessThanOrEqual(80);
    expect(n!.title.endsWith('…')).toBe(true);
    expect(n!.body.length).toBeLessThanOrEqual(400);
    expect(n!.body.endsWith('change.')).toBe(true);
  });
});
