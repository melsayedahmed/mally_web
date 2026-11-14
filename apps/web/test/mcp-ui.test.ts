/**
 * The MCP pages in Arabic and English: Settings → AI clients (Free: what Pro
 * adds and how to upgrade; Pro: the endpoint, setup steps and each
 * connection with its permission and disconnect) and the OAuth consent page
 * (what the client asks for, writes off by default, Pro required).
 */
import { type McpAuthorizeInfo, type McpStatus, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { McpSection } from '../src/features/mcp/McpSection';
import { OAuthAuthorizePage } from '../src/pages/OAuthAuthorizePage';
import { AuthContext } from '../src/state/auth';
import { ToastProvider } from '../src/components/ui/Toast';

const ENDPOINT = 'https://mally-finance.vercel.app/api/mcp';
const CONNECTIONS: McpStatus['connections'] = [
  { id: 1, kind: 'oauth', name: 'Claude', canWrite: true, createdAt: '2026-10-01T10:00:00.000Z', lastUsedAt: '2026-10-30T09:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z' },
  { id: 2, kind: 'token', name: 'Claude Code على اللابتوب', canWrite: false, createdAt: '2026-10-20T10:00:00.000Z', lastUsedAt: null, expiresAt: '2027-01-18T10:00:00.000Z' },
];

function render(element: ReactElement, data: [unknown[], unknown], path = '/settings/ai-clients') {
  const qc = new QueryClient();
  qc.setQueryData(data[0], data[1]);
  const auth = { user: { email: 'user@example.com' } } as never;
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(AuthContext.Provider, { value: auth }, createElement(ToastProvider, null, createElement(MemoryRouter, { initialEntries: [path] }, element)))),
  );
}
const status = (s: Partial<McpStatus>): [unknown[], McpStatus] => [['mcp'], { pro: true, endpoint: ENDPOINT, connections: CONNECTIONS, ...s }];

afterEach(() => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'ar' })));

describe('Settings → AI clients', () => {
  it('Free: what Pro adds and how to upgrade; no token can be created', () => {
    const html = render(createElement(McpSection), status({ pro: false, connections: [] }));
    for (const s of ['خادم MCP ميزة لمشتركي Pro.', 'الترقية إلى Pro', 'href="/subscription"', ENDPOINT, 'لا يوجد عميل متصل بحسابك.']) expect(html).toContain(s);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?رمز وصول جديد/);
  });

  it('Pro: the endpoint, setup steps and each connection with its permission and disconnect', () => {
    const html = render(createElement(McpSection), status({}));
    for (const s of ['2 متصل', ENDPOINT, 'Claude Code', 'ChatGPT', 'Cursor', 'VS Code', 'تسجيل دخول (OAuth)', 'رمز وصول', 'قراءة وتجهيز عمليات', 'قراءة فقط', 'لم يُستخدم بعد', 'قطع الاتصال', 'قطع الكل']) expect(html).toContain(s);
    expect(html).not.toContain('الترقية إلى Pro');
    // The endpoint is code, left to right.
    expect(html).toMatch(/<code dir="ltr"[^>]*>https:\/\/mally-finance\.vercel\.app\/api\/mcp<\/code>/);
  });

  it('English: the same page, translated', () => {
    registerTranslations('en', en);
    setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: 'en' }));
    const html = render(createElement(McpSection), status({ pro: false, connections: [] }));
    for (const s of ['AI clients (MCP)', 'The MCP server is a Pro feature.', 'Upgrade to Pro', 'MCP server address', 'How to connect', 'Connected clients']) expect(html).toContain(s);
    expect(html).not.toMatch(/[؀-ۿ]{4,}/);
  });
});

describe('the OAuth consent page', () => {
  const SEARCH = '?client_id=mcpc_x&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&response_type=code&code_challenge=abc&code_challenge_method=S256';
  const info = (i: Partial<McpAuthorizeInfo>): [unknown[], McpAuthorizeInfo] => [['oauth-authorize', SEARCH], { clientName: 'Claude', clientUri: null, redirectHost: 'claude.ai', wantsWrite: true, pro: true, ...i }];

  it('names the client and where the browser returns; reading only unless writing is turned on', () => {
    const html = render(createElement(OAuthAuthorizePage), info({}), `/oauth/authorize${SEARCH}`);
    for (const s of ['يطلب «Claude» الوصول إلى حسابك في «مالي».', 'claude.ai', 'السماح بتجهيز العمليات', '(طلبها العميل)', 'رفض', 'السماح', 'user@example.com']) expect(html).toContain(s);
    // Writing is never pre-approved.
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*>/);
  });

  it('a Free account can only refuse, and is shown how to upgrade', () => {
    const html = render(createElement(OAuthAuthorizePage), info({ pro: false }), `/oauth/authorize${SEARCH}`);
    expect(html).toContain('ربط عملاء الذكاء الاصطناعي ميزة لمشتركي Pro.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?السماح<\/button>/);
  });
});
