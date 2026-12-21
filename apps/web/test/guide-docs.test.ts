/**
 * The product guide stays complete and consistent: every app route is
 * documented or deliberately excluded, every topic has both languages, real
 * sources, valid related links and all its screenshots (desktop + phone, both
 * languages) on disk and in the manifest; the landing page links only to
 * existing topics; search finds topics in either language.
 * (Staleness — code changed after the screenshots or the text — is checked by
 * `npm run docs:check`, which also runs in `npm run verify`.)
 */
import { describe, expect, it } from 'vitest';
import { appRoutes, checkDocs, sourceHash } from '../../../scripts/docs/lib';
import { GUIDE_TOPICS, normalizeSearch, searchTopics, topicById } from '../src/features/guide/registry';

describe('route discovery', () => {
  it('reads every page declared in App.tsx (nested ones joined) and each settings tab', () => {
    const routes = appRoutes();
    for (const r of ['/', '/wallets', '/credit-cards/:id', '/investments/subscriptions/offerings/:id', '/settings/categories', '/settings/account', '/settings/preferences', '/settings/ai-clients', '/oauth/authorize', '/admin', '/admin/users/:id', '/privacy', '/guide/:topicId', '*']) {
      expect(routes, r).toContain(r);
    }
    expect(routes.filter((r) => r.startsWith('/settings/') && r !== '/settings/*')).toHaveLength(10);
  });
});

describe('documentation completeness', () => {
  const report = checkDocs();
  it('has no missing coverage, broken reference, missing text or missing screenshot', () => {
    expect(report.errors).toEqual([]);
  });
  it('documents every user-facing route; only admin, the settings shell, the fallback, the landing page, the /app/* alias and the guide itself are left out', () => {
    // 20: the admin pages (four more since /admin/updates, /admin/billing, /admin/sms-templates and /admin/app-banners), the other exclusions named above, and the retired /goals redirect.
    expect(report.coverage.excluded).toBeLessThanOrEqual(20);
    expect(report.coverage.documented + report.coverage.excluded).toBe(report.coverage.routes);
  });
  it('has no image file that no topic uses', () => {
    expect(report.orphans).toEqual([]);
  });
});

describe('change detection', () => {
  it('a topic’s source hash is stable and covers its files', () => {
    const t = topicById('wallets')!;
    expect(sourceHash(t)).toBe(sourceHash(t));
    expect(sourceHash(t)).toMatch(/^[0-9a-f]{16}$/);
    expect(sourceHash({ ...t, sources: [...t.sources, 'apps/web/src/pages/GoldPage.tsx'] })).not.toBe(sourceHash(t));
  });
});

describe('search', () => {
  it('finds topics by Arabic (spelling variants ignored) and English words', () => {
    expect(normalizeSearch('الأمـوال إحتياطي')).toBe('الاموال احتياطي');
    expect(searchTopics('جمعيه').map((t) => t.id)).toContain('associations');
    expect(searchTopics('ذهب')[0]!.id).toBe('gold');
    expect(searchTopics('').length).toBe(0);
    expect(searchTopics('zzzz-nothing')).toEqual([]);
  });
  it('every topic id is unique and readable', () => {
    expect(new Set(GUIDE_TOPICS.map((t) => t.id)).size).toBe(GUIDE_TOPICS.length);
  });
});
