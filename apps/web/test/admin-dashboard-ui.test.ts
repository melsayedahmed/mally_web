/** Admin dashboard wording and links: every warning code, administrator actions, and filters opened from a link. */
import type { AdminWarning, SecurityEventItem } from '@pfm/shared';
import { describe, expect, it } from 'vitest';
import { quotaLevel } from '../src/features/admin/ai-usage';
import { filtersFromUrl } from '../src/features/admin/filters';
import { adminActionText } from '../src/features/admin/security';
import { warningText } from '../src/features/admin/warnings';

describe('warningText', () => {
  const all: AdminWarning[] = [
    { code: 'migrations_pending', severity: 'critical', ids: ['0054_a', '0055_b'] },
    { code: 'daily_not_scheduled', severity: 'warning' },
    { code: 'daily_stalled', severity: 'critical', startedAt: '2026-10-17T09:00:00Z' },
    { code: 'daily_failed', severity: 'critical', at: '2026-10-17T09:00:00Z' },
    { code: 'daily_partial', severity: 'warning', at: '2026-10-17T09:00:00Z', steps: ['email', 'unknown_step'] },
    { code: 'daily_overdue', severity: 'warning', lastRunAt: null },
    { code: 'email_not_configured', severity: 'warning' },
    { code: 'email_failed', severity: 'warning', count: 1200 },
    { code: 'market_sync_failed', severity: 'warning', count: 2 },
  ];

  it('words every code and links to where it is handled', () => {
    for (const w of all) {
      const t = warningText(w);
      expect(t.title, w.code).toBeTruthy();
      expect(t.detail, w.code).toBeTruthy();
      expect(t.to, w.code).toBe(w.code === 'market_sync_failed' ? '/admin/market' : '/admin/system');
    }
  });

  it('names failed steps and keeps the numbers', () => {
    expect(warningText(all[0]!)).toMatchObject({ title: '2 ترحيل لقاعدة البيانات لم يُطبَّق', detail: '0054_a، 0055_b' });
    expect(warningText(all[4]!).detail).toContain('رسائل البريد، unknown_step');
    expect(warningText(all[5]!).detail).toBe('لم يُسجَّل أي تشغيل بعد. تحقق من الجدولة.');
    expect(warningText(all[7]!).title).toContain('1,200');
  });
});

describe('the assistant\'s daily requests', () => {
  it('turn amber from 80% of the provider\'s quota and red once it is used up', () => {
    expect(quotaLevel(0, 500)).toBe('ok');
    expect(quotaLevel(399, 500)).toBe('ok');
    expect(quotaLevel(400, 500)).toBe('near');
    expect(quotaLevel(500, 500)).toBe('full');
    expect(quotaLevel(620, 500)).toBe('full');
    expect(quotaLevel(620, null)).toBe('ok');
  });
});

describe('adminActionText', () => {
  const event = (kind: string, detail: Record<string, unknown>): SecurityEventItem => ({
    id: 1,
    kind,
    userId: 1,
    userEmail: 'admin@example.com',
    subjectHash: null,
    clientHash: null,
    detail,
    createdAt: '2026-10-17T09:00:00Z',
  });

  it('says what was done and to which account — never amounts', () => {
    expect(adminActionText(event('admin_user_suspended', { targetUserId: 12, sessionsEnded: 2 }))).toEqual({ text: 'أوقف حساباً', targetUserId: 12 });
    expect(adminActionText(event('admin_user_reactivated', { targetUserId: 12 }))).toEqual({ text: 'أعاد تفعيل حساب', targetUserId: 12 });
    expect(adminActionText(event('admin_announcement', { kind: 'maintenance', email: true }))).toEqual({ text: 'أرسل إعلاناً (وبالبريد)', targetUserId: null });
    expect(adminActionText(event('admin_market_change', { entity: 'security', action: 'archive', id: 4, symbol: 'COMI' })).text).toBe('أرشف ورقة مالية COMI');
    expect(adminActionText(event('admin_market_change', { entity: 'settings', action: 'update' })).text).toBe('عدّل إعدادات المزامنة');
    expect(adminActionText(event('admin_something_new', {})).text).toBe('admin_something_new');
  });
});

describe('filtersFromUrl', () => {
  it('opens the users list with the filters a link names, and ignores anything else', () => {
    expect(filtersFromUrl(new URLSearchParams('activity=active'))).toEqual({ role: '', status: '', activity: 'active' });
    expect(filtersFromUrl(new URLSearchParams('status=suspended&role=admin'))).toEqual({ role: 'admin', status: 'suspended', activity: '' });
    expect(filtersFromUrl(new URLSearchParams('status=frozen&role=root&activity=%27%3B'))).toEqual({ role: '', status: '', activity: '' });
    expect(filtersFromUrl(new URLSearchParams(''))).toEqual({ role: '', status: '', activity: '' });
  });
});
