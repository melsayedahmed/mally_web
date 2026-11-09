/**
 * Transaction colour tags in the web app (static markup): compact badges in
 * the palette's light and dark colours, a few tags then "+N" with the rest
 * named for screen readers, the picker as real checkboxes (search, create,
 * the per-record limit), the settings list's empty state, and Arabic RTL /
 * English LTR. Illustrative data only.
 */
import { MAX_TAGS_PER_TRANSACTION, SUGGESTED_TAGS, TAG_COLORS, type TagRef, type TransactionTag, registerTranslations, setMoneyDisplayResolver, tagIdsQuery, transactionTagSchema } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { TAG_STYLE, TagBadge, TagList, TagPicker } from '../src/features/tags/ui';
import { TagsSection } from '../src/features/tags/TagsSection';
import { ToastProvider } from '../src/components/ui/Toast';

const tag = (id: number, name: string, color: TagRef['color'] = 'teal'): TransactionTag => ({ id, name, color, incomeCount: 0, expenseCount: id, usageCount: id });
const TAGS = [tag(1, 'عمل', 'blue'), tag(2, 'شخصي', 'violet'), tag(3, 'عائلة', 'pink'), tag(4, 'مناسبة', 'orange')];
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
afterEach(() => lang('ar'));

describe('badges', () => {
  it('a compact badge with its colour in light and dark, and a dot', () => {
    const out = html(createElement(TagBadge, { tag: TAGS[0]! }));
    expect(out).toContain('data-tag');
    expect(out).toContain('bg-blue-50 text-blue-700');
    expect(out).toContain('dark:bg-blue-500/15 dark:text-blue-200');
    expect(plain(out)).toContain('عمل');
  });

  it('every palette colour has light and dark styles', () => {
    for (const c of TAG_COLORS) {
      expect(TAG_STYLE[c].badge).toMatch(/^bg-\w+-(50|100) text-\w+-(700|800) ring-\w+-200 dark:bg-\w+-500\/15 dark:text-\w+-200 dark:ring-\w+-500\/30$/);
      expect(TAG_STYLE[c].dot).toBe(`bg-${c}-500`);
    }
  });

  it('many tags: the first two, then "+N" naming the rest; all of them for screen readers', () => {
    const out = html(createElement(TagList, { tags: TAGS }));
    expect(out.match(/data-tag/g)).toHaveLength(2);
    expect(out).toContain('+2');
    expect(out).toContain('title="عائلة، مناسبة"');
    expect(out).toContain('aria-label="الوسوم: عمل، شخصي، عائلة، مناسبة"');
    expect(html(createElement(TagList, { tags: [] }))).toBe('');
  });
});

describe('the picker', () => {
  const picker = (props: Partial<Parameters<typeof TagPicker>[0]> = {}) => html(createElement(TagPicker, { tags: TAGS, selected: [1], onChange: () => undefined, ...props }));

  it('each tag is a checkbox showing whether it is on', () => {
    const out = picker();
    expect(out.match(/role="checkbox"/g)).toHaveLength(4);
    expect(out).toMatch(/role="checkbox" aria-checked="true"[^>]*>.*?عمل/);
    expect(out).toMatch(/role="checkbox" aria-checked="false"/);
  });

  it('with "create": a search box to type a new name', () => {
    expect(picker({ onCreate: () => undefined })).toContain('ابحث أو اكتب اسم وسم جديد…');
    expect(picker()).not.toContain('<input'); // few tags, nothing to create: no box
  });

  it('at the limit, the unchosen tags are disabled and it says why', () => {
    const out = picker({ selected: [1, 2], limit: 2 });
    expect(out.match(/aria-checked="false" disabled=""/g)).toHaveLength(2);
    expect(plain(out)).toContain('يمكن وضع 2 أوسمة على الأكثر للعملية');
    expect(MAX_TAGS_PER_TRANSACTION).toBe(10);
  });

  it('English labels', () => {
    registerTranslations('en', en);
    lang('en');
    expect(picker({ onCreate: () => undefined })).toContain('Search, or type a new tag name…');
    expect(html(createElement(TagList, { tags: TAGS }))).toContain('aria-label="Tags: عمل، شخصي، عائلة، مناسبة"'); // the user's own names stay as written
  });
});

describe('settings: the tags list', () => {
  const section = (setup: (qc: QueryClient) => void) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    setup(qc);
    return plain(html(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(TagsSection))))));
  };
  it('loading, empty (with the suggested tags offered) and the list with usage', () => {
    expect(section(() => undefined)).toContain('جارٍ التحميل');
    const empty = section((qc) => qc.setQueryData(['transaction-tags'], []));
    expect(empty).toContain('لا توجد وسوم بعد');
    expect(empty).toContain('إضافة الوسوم المقترحة');
    const list = section((qc) => qc.setQueryData(['transaction-tags'], [tag(5, 'عمل', 'blue'), { ...tag(6, 'شخصي'), usageCount: 0, expenseCount: 0 }]));
    expect(list).toContain('5 عملية');
    expect(list).toContain('غير مستخدم');
    expect(list).toContain('2 من 50 وسماً');
  });
});

describe('shared rules', () => {
  it('names: trimmed, 1–30 characters; colours only from the palette', () => {
    expect(transactionTagSchema.parse({ name: '  عمل ', color: 'blue' })).toEqual({ name: 'عمل', color: 'blue' });
    expect(transactionTagSchema.safeParse({ name: '', color: 'blue' }).success).toBe(false);
    expect(transactionTagSchema.safeParse({ name: 'x'.repeat(31), color: 'blue' }).success).toBe(false);
    expect(transactionTagSchema.safeParse({ name: 'x', color: '#00ff00' }).success).toBe(false);
  });
  it('the list filter "3,7": ids only, no repeats, junk dropped', () => {
    expect(tagIdsQuery.parse('3,7,3,abc,-1,0,2.5')).toEqual([3, 7]);
    expect(tagIdsQuery.parse(undefined)).toEqual([]);
  });
  it('suggested tags are named in both languages', () => {
    expect(SUGGESTED_TAGS.map((s) => s.en)).toEqual(['Essential', 'Personal', 'Work', 'Family', 'Reimbursable', 'Occasion']);
    expect(SUGGESTED_TAGS.every((s) => /[؀-ۿ]/.test(s.ar) && TAG_COLORS.includes(s.color))).toBe(true);
  });
});
