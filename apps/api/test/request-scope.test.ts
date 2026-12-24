/**
 * Request scope inventory (security review 2026-11-29, BYPASSRLS question).
 *
 * Every route runs as the restricted role pfm_app under row-level security unless it is declared otherwise
 * (config.public / config.tenant = false). Those exceptions run with the API's own rights (mally_app, which
 * bypasses RLS), so each one is listed here on purpose: a new route outside the user's data scope fails this
 * test until it is reviewed and added. Admin routes must all be admin; every other route must be 'tenant'.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenantDb } from "../src/db/tenant";
import { type TestContext, createTestContext, testPhone } from "./helpers";

/** Reviewed routes that do not run inside the signed-in user's RLS scope: '<scope> <METHOD> <url>'. */
const OUTSIDE_TENANT_SCOPE = [
  "account DELETE /api/account/avatar",
  "account DELETE /api/account/devices/:id",
  "account DELETE /api/account/mcp/connections",
  "account DELETE /api/account/mcp/connections/:id",
  "account DELETE /api/account/sessions/:id",
  "account DELETE /api/ai/consent",
  "account GET /api/account",
  "account GET /api/account/avatar",
  "account GET /api/account/devices",
  "account GET /api/account/mcp",
  "account GET /api/account/mfa",
  "account GET /api/account/sessions",
  "account GET /api/activity",
  "account GET /api/ai/status",
  "account GET /api/avatars/:key",
  "account GET /api/billing",
  "account GET /api/billing/requests/:id/proof",
  "account GET /api/getting-started",
  "account GET /api/oauth/authorize/info",
  "account GET /api/onboarding",
  "account GET /api/referrals",
  "account GET /api/referrals/leaderboard",
  "account PATCH /api/account",
  "account PATCH /api/account/mcp/connections/:id",
  "account PATCH /api/account/name",
  "account PATCH /api/getting-started",
  "account POST /api/account/change-password",
  "account POST /api/account/delete",
  "account POST /api/account/devices",
  "account POST /api/account/email-verification",
  "account POST /api/account/mcp/tokens",
  "account POST /api/account/mfa/disable",
  "account POST /api/account/mfa/enable",
  "account POST /api/account/mfa/recovery-codes",
  "account POST /api/account/mfa/setup",
  "account POST /api/account/mfa/verify",
  "account POST /api/account/sessions/revoke-others",
  "account POST /api/ai/actions/:id/cancel",
  "account POST /api/ai/actions/:id/confirm",
  "account POST /api/ai/ask",
  "account POST /api/ai/consent",
  "account POST /api/billing/quote",
  "account POST /api/billing/requests",
  "account POST /api/billing/requests/:id/cancel",
  "account POST /api/billing/trial",
  "account POST /api/oauth/authorize",
  "account POST /api/onboarding/complete",
  "account POST /api/onboarding/initial-position",
  // The phone's FCM token moves between accounts (one token, one account) and the test send reads only the caller's phones: server rights, the session's own user id.
  "account POST /api/push/mobile",
  "account POST /api/push/mobile/test",
  "account POST /api/push/test",
  "account PUT /api/account/avatar",
  "account PUT /api/ai/settings",
  "account PUT /api/onboarding",
  "account PUT /api/referrals/settings",
  "admin DELETE /api/admin/updates/:id",
  "admin GET /api/admin/activity",
  "admin GET /api/admin/ai-usage",
  "admin GET /api/admin/analytics/features",
  "admin GET /api/admin/analytics/gamification",
  "admin GET /api/admin/analytics/monthly-activity",
  "admin GET /api/admin/analytics/user-growth",
  "admin GET /api/admin/analytics/wealth-history",
  "admin GET /api/admin/announcements",
  "admin GET /api/admin/billing/coupons",
  "admin GET /api/admin/billing/coupons/:id/usage",
  "admin GET /api/admin/billing/requests",
  "admin GET /api/admin/billing/requests/:id/proof",
  "admin GET /api/admin/billing/settings",
  "admin GET /api/admin/billing/stats",
  "admin GET /api/admin/billing/subscribers",
  "admin GET /api/admin/billing/subscribers/:id",
  "admin GET /api/admin/market/exchanges",
  "admin GET /api/admin/market/offerings",
  "admin GET /api/admin/market/price-sources",
  "admin GET /api/admin/market/overview",
  "admin GET /api/admin/market/runs",
  "admin GET /api/admin/market/securities",
  "admin GET /api/admin/overview",
  "admin GET /api/admin/referrals",
  "admin GET /api/admin/referrals/ladder-backfill",
  "admin GET /api/admin/security-events",
  "admin GET /api/admin/support/audit",
  "admin GET /api/admin/support/users/:id/audit",
  "admin GET /api/admin/support/users/:id/diagnostics",
  "admin GET /api/admin/support/users/:id/sections/:section",
  "admin GET /api/admin/system",
  "admin GET /api/admin/system/history",
  "admin GET /api/admin/system/thresholds",
  "admin GET /api/admin/updates",
  "admin GET /api/admin/users",
  "admin GET /api/admin/users/:id",
  "admin PATCH /api/admin/billing/coupons/:id",
  "admin PATCH /api/admin/updates/:id",
  "admin POST /api/admin/announcements",
  "admin POST /api/admin/billing/coupons",
  "admin POST /api/admin/billing/requests/:id/approve",
  "admin POST /api/admin/billing/requests/:id/reject",
  "admin POST /api/admin/billing/revenue/reset",
  "admin POST /api/admin/billing/subscribers/:id/cancel",
  "admin POST /api/admin/billing/subscribers/:id/grant",
  "admin POST /api/admin/billing/subscribers/:id/revoke",
  "admin POST /api/admin/market/exchanges",
  "admin POST /api/admin/market/exchanges/:code/status",
  "admin POST /api/admin/market/offerings",
  "admin POST /api/admin/market/offerings/:id/phase",
  "admin POST /api/admin/market/offerings/:id/status",
  "admin POST /api/admin/market/price-sources/check",
  "admin POST /api/admin/market/securities",
  "admin POST /api/admin/market/securities/:id/status",
  "admin POST /api/admin/market/sync",
  "admin POST /api/admin/referrals/:id/reprocess",
  "admin POST /api/admin/support/users/:id/actions",
  "admin POST /api/admin/support/users/:id/preview",
  "admin POST /api/admin/updates",
  // Bank message templates: a platform table (no user rows); every change is in the security log.
  "admin GET /api/admin/app-banners",
  "admin POST /api/admin/app-banners",
  "admin PATCH /api/admin/app-banners/:id",
  "admin DELETE /api/admin/app-banners/:id",
  "admin GET /api/admin/sms-templates",
  "admin POST /api/admin/sms-templates",
  "admin POST /api/admin/sms-templates/preview",
  "admin PATCH /api/admin/sms-templates/:id",
  "admin DELETE /api/admin/sms-templates/:id",
  "admin POST /api/admin/updates/:id/publish",
  "admin POST /api/admin/updates/:id/unpublish",
  "admin POST /api/admin/users/:id/status",
  "admin PUT /api/admin/billing/settings",
  "admin PUT /api/admin/market/exchanges/:code",
  "admin PUT /api/admin/market/offerings/:id",
  "admin PUT /api/admin/market/securities/:id",
  "admin PUT /api/admin/market/settings",
  "admin PUT /api/admin/system/thresholds",
  "device DELETE /api/quick-entry/device",
  "public DELETE /api/mcp",
  "public GET /.well-known/oauth-authorization-server",
  "public GET /.well-known/oauth-protected-resource",
  "public GET /.well-known/oauth-protected-resource/api/mcp",
  "public GET /.well-known/openid-configuration",
  "public GET /api/auth/session",
  "public GET /api/health",
  "public GET /api/internal/daily-jobs",
  // The scheduler's other jobs (CRON_SECRET, 404 without it): the evening streaks, the exchange rates, the gold and
  // silver prices, the EGX prices — each account's part runs in that account's own scope.
  "public GET /api/internal/evening-jobs",
  "public GET /api/internal/fx-rates",
  "public GET /api/internal/metal-prices",
  "public GET /api/internal/news-refresh",
  "public GET /api/internal/stock-prices",
  "public GET /api/internal/wealth-snapshot",
  "public GET /api/legal/privacy",
  "public GET /api/mcp",
  "public POST /api/auth/forgot-password",
  "public POST /api/auth/login",
  "public POST /api/auth/logout",
  "public POST /api/auth/mfa",
  "public POST /api/auth/register",
  "public POST /api/auth/reset-password",
  "public POST /api/auth/reset-password/check",
  "public POST /api/auth/verify-email",
  "public POST /api/mcp",
  "public POST /api/oauth/register",
  "public POST /api/oauth/revoke",
  "public POST /api/oauth/token",
];

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({
    // A route declared like every data route (no config): it must run as pfm_app, as the signed-in user.
    beforeReady: (app) =>
      app.get("/api/test/request-scope", async () => {
        const { rows } = await tenantDb.query<{
          role: string;
          uid: string;
          bypass: boolean;
        }>(
          `SELECT current_user AS role, current_setting('app.user_id', true) AS uid,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`,
        );
        return { data: rows[0] };
      }),
  });
});
afterAll(async () => ctx?.close());

describe("request scope inventory", () => {
  it("only the reviewed routes run outside the row-level security scope of the user", () => {
    const outside = ctx.app.routeScopes
      .filter(
        (r) =>
          r.scope !== "tenant" &&
          r.method !== "HEAD" &&
          !r.url.startsWith("/api/test/"),
      )
      .map((r) => `${r.scope} ${r.method} ${r.url}`)
      .sort();
    expect(outside).toEqual([...OUTSIDE_TENANT_SCOPE].sort());
  });

  it("every /api/admin route is an admin route, and admin routes live under /api/admin", () => {
    for (const r of ctx.app.routeScopes) {
      if (r.url.startsWith("/api/admin"))
        expect(r.scope, `${r.method} ${r.url}`).toBe("admin");
      if (r.scope === "admin")
        expect(r.url.startsWith("/api/admin"), `${r.method} ${r.url}`).toBe(
          true,
        );
    }
  });

  it("financial data routes (the other 500+) are all tenant routes", () => {
    const tenant = ctx.app.routeScopes.filter((r) => r.scope === "tenant");
    expect(tenant.length).toBeGreaterThan(500);
    for (const prefix of [
      "/api/transactions",
      "/api/wallets",
      "/api/investments",
      "/api/credit-cards",
      "/api/reports",
      "/api/export",
      "/api/import",
      "/api/freelance",
      "/api/zakat",
    ]) {
      const hits = ctx.app.routeScopes.filter(
        (r) => r.url.startsWith(prefix) && r.method !== "HEAD",
      );
      for (const r of hits)
        expect(r.scope, `${r.method} ${r.url}`).toBe("tenant");
    }
  });

  it("a data route runs as pfm_app (no BYPASSRLS) with app.user_id set to the signed-in user only", async () => {
    const a = await ctx.registerUser("scope.a@example.com", testPhone());
    const b = await ctx.registerUser("scope.b@example.com", testPhone());
    const ra = await ctx.request(
      "GET",
      "/api/test/request-scope",
      undefined,
      a.cookie,
    );
    const rb = await ctx.request(
      "GET",
      "/api/test/request-scope",
      undefined,
      b.cookie,
    );
    expect(ra.body.data).toEqual({
      role: "pfm_app",
      uid: String(a.id),
      bypass: false,
    });
    expect(rb.body.data).toEqual({
      role: "pfm_app",
      uid: String(b.id),
      bypass: false,
    });
    expect((await ctx.request("GET", "/api/test/request-scope")).status).toBe(
      401,
    );
  });
});
