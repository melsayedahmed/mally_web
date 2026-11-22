/** Referrals in the browser: keeping a link's code until sign-up, and the page (counts, progress, leaderboard, privacy) in Arabic and English. */
import { type MyReferrals, type ReferralLeaderboard, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { captureReferral, clearReferral, pendingReferral } from '../src/features/referrals/capture';
import { ReferralsPage } from '../src/pages/ReferralsPage';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('a referral link’s code is kept until sign-up', () => {
  it('kept from ?ref= (normalised), sent at sign-up, dropped after 30 days or when cleared', () => {
    const s = memory();
    const now = Date.UTC(2026, 9, 25);
    expect(captureReferral('?ref=ab12cd34', now, s)).toBe('AB12CD34');
    expect(pendingReferral(now + 29 * 86_400_000, s)).toBe('AB12CD34');
    expect(pendingReferral(now + 31 * 86_400_000, s)).toBeNull();
    captureReferral('?utm=x&ref=ZZZZ9999', now, s);
    clearReferral(s);
    expect(pendingReferral(now, s)).toBeNull();
  });

  it('a malformed code, no code, or broken storage keeps nothing and never throws', () => {
    const s = memory();
    for (const q of ['', '?ref=', '?ref=<script>', '?ref=ab', `?ref=${'A'.repeat(40)}`]) expect(captureReferral(q, Date.now(), s)).toBeNull();
    expect(pendingReferral(Date.now(), s)).toBeNull();
    s.setItem('pfm.referral', '{not json');
    expect(pendingReferral(Date.now(), s)).toBeNull();
    const refusing = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    expect(captureReferral('?ref=AB12CD34', Date.now(), refusing)).toBe('AB12CD34');
  });
});

const DATA: MyReferrals = {
  code: 'AB12CD34',
  link: 'https://mali.example/register?ref=AB12CD34',
  registrations: 8,
  paid: 7,
  awaitingEmail: 2,
  registrationProgress: { earned: 1, current: 3, per: 5 },
  // 7 paid, 6 eligible (one revoked): rungs 2 and 5 reached, 4 months; next 10 (+6), 4 to go.
  paidLadder: {
    eligible: 6,
    months: 4,
    rungsReached: 2,
    rungs: [
      { threshold: 2, months: 1, reached: true },
      { threshold: 5, months: 3, reached: true },
      { threshold: 10, months: 6, reached: false },
    ],
    next: { threshold: 10, months: 6, remaining: 4 },
  },
  rewardMonths: 5,
  rewards: [
    { milestone: 'paid_ladder', milestoneNumber: 2, threshold: 5, months: 3, grantedAt: '2026-10-22T10:00:00Z', startsAt: '2026-11-20T10:00:00Z', endsAt: '2027-02-20T10:00:00Z' },
    { milestone: 'paid_ladder', milestoneNumber: 1, threshold: 2, months: 0, grantedAt: '2026-10-21T10:00:00Z', startsAt: null, endsAt: null },
    { milestone: 'registrations', milestoneNumber: 1, threshold: 5, months: 1, grantedAt: '2026-10-20T10:00:00Z', startsAt: '2026-10-20T10:00:00Z', endsAt: '2026-11-20T10:00:00Z' },
  ],
  referrals: [
    { n: 1, status: 'paid', joinedAt: '2026-10-01T10:00:00Z' },
    { n: 2, status: 'registered', joinedAt: '2026-10-02T10:00:00Z' },
    { n: 3, status: 'awaiting_email', joinedAt: '2026-10-03T10:00:00Z' },
  ],
  proUntil: '2026-11-20T10:00:00Z',
  leaderboardHidden: false,
  rank: 5,
};
const BOARD: ReferralLeaderboard = {
  entries: [
    { rank: 1, name: 'سارة', anonymous: false, registrations: 20, paid: 3, isMe: false },
    { rank: 2, name: null, anonymous: true, registrations: 15, paid: 0, isMe: false },
    { rank: 3, name: 'عضو #A1B2', anonymous: true, registrations: 12, paid: 1, isMe: false },
    { rank: 4, name: 'منى', anonymous: false, registrations: 9, paid: 0, isMe: false },
  ],
  me: { rank: 5, name: 'أنا', anonymous: false, registrations: 8, paid: 1, isMe: true },
  participants: 5,
};

function render(data: MyReferrals, board: ReferralLeaderboard) {
  const qc = new QueryClient();
  qc.setQueryData(['referrals'], data);
  qc.setQueryData(['referrals', 'leaderboard'], board);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, createElement(ReferralsPage)))));
}
afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('the referrals page', () => {
  it('Arabic: code, link, copy, counts, progress, podium, own place, invites without identity, rewards', () => {
    const html = render(DATA, BOARD);
    expect(html).toContain('AB12CD34');
    expect(html).toContain('https://mali.example/register?ref=AB12CD34');
    expect(html).toContain('aria-label="نسخ الكود"');
    expect(html).toContain('نسخ الرابط');
    // Progress from the server's numbers.
    expect(html).toMatch(/data-progress="registrations"[\s\S]*?3 \/ 5/);
    // The paid ladder: eligible / next rung, the rungs reached, what's left; the revoked one is said not to count.
    expect(html).toMatch(/data-progress="paid"[\s\S]*?6 \/ 10/);
    expect(html.match(/data-reached="true"/g)).toHaveLength(2);
    expect(html).toContain('باقي 4 للمكافأة التالية: 6 أشهر Pro');
    expect(html).toContain('1 لا تُحتسب (اشتراك ملغى)');
    // A rung covered by earlier rewards is listed without a Pro period.
    expect(html).toContain('مرحلة محققة');
    expect(html).toContain('مغطاة بمكافآتك السابقة');
    expect(html).toContain('3 أشهر Pro');
    expect(html).toContain('aria-valuenow="3"');
    // Podium: three places, the hidden account anonymous, a nameless one by its tag.
    expect(html.match(/data-podium/g)).toHaveLength(1);
    for (const x of ['المركز الأول', 'المركز الثاني', 'المركز الثالث', 'عضو مجهول', 'عضو #A1B2', 'سارة']) expect(html).toContain(x);
    expect(html).toContain('ترتيبك');
    expect(html).toMatch(/data-rank="5"[\s\S]*?\(أنت\)/);
    // Invites: order and status only.
    for (const x of ['دعوة #1', 'اشترك في Pro', 'تسجيل ناجح', 'بانتظار تأكيد البريد']) expect(html).toContain(x);
    expect(html).not.toMatch(/@/);
    expect(html).toContain('عند 5 تسجيلات ناجحة');
  });

  it('English: every text translated', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(DATA, BOARD);
    for (const x of ['Invite friends and earn Pro', 'Copy link', 'Leaderboard', 'First place', 'Anonymous member', 'Member #A1B2', 'Your rank', 'Invite #1', '6 months of Pro', 'Milestone reached', 'covered by your earlier rewards']) expect(html).toContain(x);
    // Only the members' own names (and their initials, in the photo circle) stay in Arabic.
    const visible = html.replace(/<[^>]+>/g, ' ').replace(/سارة|منى|أنا/g, '').replace(/(^|\s)[سمأ](?=\s)/g, ' ');
    expect(visible).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('empty: no invites, no rewards, nobody on the board yet', () => {
    const html = render({ ...DATA, registrations: 0, paid: 0, awaitingEmail: 0, registrationProgress: { earned: 0, current: 0, per: 5 }, paidLadder: { eligible: 0, months: 0, rungsReached: 0, rungs: [{ threshold: 2, months: 1, reached: false }], next: { threshold: 2, months: 1, remaining: 2 } }, rewardMonths: 0, rewards: [], referrals: [], proUntil: null, rank: null }, { entries: [], me: null, participants: 0 });
    for (const x of ['لا توجد دعوات بعد', 'لا توجد مكافآت بعد', 'لا يوجد متصدرون بعد', 'غير مشترك']) expect(html).toContain(x);
  });
});
