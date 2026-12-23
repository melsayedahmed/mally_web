import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense, lazy } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { AppShell } from './components/layout/AppShell';
import { ScrollManager } from './components/layout/ScrollManager';
import { ALL_NAV_ITEMS, APP_HOME } from './components/layout/navigation';
import { Card } from './components/ui/Card';
import { EmptyState, Spinner } from './components/ui/States';
import { ToastProvider } from './components/ui/Toast';
import { MfaPrompt } from './features/admin/MfaPrompt';
import { UnsavedChangesGuard } from './components/ui/UnsavedChanges';
import { IconTooltips } from './components/ui/IconTooltips';
import { ApiError } from './lib/api';
import { ComingSoonPage } from './pages/ComingSoonPage';
import { SettlementsPage } from './features/settlements/SettlementsPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';

// The public site (landing page and guide) loads on its own, so the app's bundle doesn't carry it.
const LandingPage = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })));
const GuidePage = lazy(() => import('./pages/GuidePage').then((m) => ({ default: m.GuidePage })));
const publicPage = (page: React.ReactNode) => <Suspense fallback={<Spinner />}>{page}</Suspense>;

/*
 * Every page of the app is its own chunk, loaded when it is first opened (the shell shows a spinner meanwhile:
 * AppShell's Suspense), so signing in downloads the shell and the page opened — not all ninety pages. The
 * sign-in pages stay in the first download: they are what a signed-out visitor sees first.
 */
const ActivityPage = lazy(() => import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((m) => ({ default: m.CalendarPage })));
const LifeEventsPage = lazy(() => import('./pages/LifeEventsPage').then((m) => ({ default: m.LifeEventsPage })));
const AnnualReportPage = lazy(() => import('./pages/AnnualReportPage').then((m) => ({ default: m.AnnualReportPage })));
const FinancialReportPage = lazy(() => import('./pages/FinancialReportPage').then((m) => ({ default: m.FinancialReportPage })));
const AssociationsPage = lazy(() => import('./pages/AssociationsPage').then((m) => ({ default: m.AssociationsPage })));
const BudgetPage = lazy(() => import('./pages/BudgetPage').then((m) => ({ default: m.BudgetPage })));
const CertificatesPage = lazy(() => import('./pages/CertificatesPage').then((m) => ({ default: m.CertificatesPage })));
const AssetDetailPage = lazy(() => import('./pages/AssetDetailPage').then((m) => ({ default: m.AssetDetailPage })));
const AssetsPage = lazy(() => import('./pages/AssetsPage').then((m) => ({ default: m.AssetsPage })));
const CurrentMonthPage = lazy(() => import('./pages/CurrentMonthPage').then((m) => ({ default: m.CurrentMonthPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })));
const GoldPage = lazy(() => import('./pages/GoldPage').then((m) => ({ default: m.GoldPage })));
const GoldReportPage = lazy(() => import('./pages/GoldReportPage').then((m) => ({ default: m.GoldReportPage })));
const HelpPage = lazy(() => import('./pages/HelpPage').then((m) => ({ default: m.HelpPage })));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const UpdatesPage = lazy(() => import('./pages/UpdatesPage').then((m) => ({ default: m.UpdatesPage })));
const SubscriptionPage = lazy(() => import('./pages/SubscriptionPage').then((m) => ({ default: m.SubscriptionPage })));
const ReferralsPage = lazy(() => import('./pages/ReferralsPage').then((m) => ({ default: m.ReferralsPage })));
const ImportExportPage = lazy(() => import('./pages/ImportExportPage').then((m) => ({ default: m.ImportExportPage })));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));
const OAuthAuthorizePage = lazy(() => import('./pages/OAuthAuthorizePage').then((m) => ({ default: m.OAuthAuthorizePage })));
const IncomePage = lazy(() => import('./pages/IncomePage').then((m) => ({ default: m.IncomePage })));
const IncomePlanningPage = lazy(() => import('./pages/IncomePlanningPage').then((m) => ({ default: m.IncomePlanningPage })));
const MonthlyReportPage = lazy(() => import('./pages/MonthlyReportPage').then((m) => ({ default: m.MonthlyReportPage })));
const LiquidityPage = lazy(() => import('./pages/LiquidityPage').then((m) => ({ default: m.LiquidityPage })));
const CreditCardDetailPage = lazy(() => import('./pages/CreditCardDetailPage').then((m) => ({ default: m.CreditCardDetailPage })));
const FreelanceClientDetailPage = lazy(() => import('./pages/freelance/FreelanceClientsPage').then((m) => ({ default: m.FreelanceClientDetailPage })));
const FreelanceClientsPage = lazy(() => import('./pages/freelance/FreelanceClientsPage').then((m) => ({ default: m.FreelanceClientsPage })));
const FreelanceOverviewPage = lazy(() => import('./pages/freelance/FreelanceOverviewPage').then((m) => ({ default: m.FreelanceOverviewPage })));
const FreelancePaymentsPage = lazy(() => import('./pages/freelance/FreelancePaymentsPage').then((m) => ({ default: m.FreelancePaymentsPage })));
const FreelanceTagsPage = lazy(() => import('./pages/freelance/FreelancePaymentsPage').then((m) => ({ default: m.FreelanceTagsPage })));
const FreelanceProjectDetailPage = lazy(() => import('./pages/freelance/FreelanceProjectDetailPage').then((m) => ({ default: m.FreelanceProjectDetailPage })));
const FreelanceProjectsPage = lazy(() => import('./pages/freelance/FreelanceProjectsPage').then((m) => ({ default: m.FreelanceProjectsPage })));
const CreditCardInstallmentsPage = lazy(() => import('./pages/CreditCardInstallmentsPage').then((m) => ({ default: m.CreditCardInstallmentsPage })));
const InstallmentPlanPage = lazy(() => import('./pages/InstallmentPlanPage').then((m) => ({ default: m.InstallmentPlanPage })));
const CreditCardsPage = lazy(() => import('./pages/CreditCardsPage').then((m) => ({ default: m.CreditCardsPage })));
const InvestmentActionsPage = lazy(() => import('./pages/InvestmentActionsPage').then((m) => ({ default: m.InvestmentActionsPage })));
const InvestmentCloudsPage = lazy(() => import('./pages/InvestmentCloudsPage').then((m) => ({ default: m.InvestmentCloudsPage })));
const InvestmentDetailPage = lazy(() => import('./pages/InvestmentDetailPage').then((m) => ({ default: m.InvestmentDetailPage })));
const InvestmentGoalsPage = lazy(() => import('./pages/InvestmentGoalsPage').then((m) => ({ default: m.InvestmentGoalsPage })));
const MarketDataPage = lazy(() => import('./pages/MarketDataPage').then((m) => ({ default: m.MarketDataPage })));
const MarketCalendarPage = lazy(() => import('./pages/MarketCalendarPage').then((m) => ({ default: m.MarketCalendarPage })));
const WatchlistPage = lazy(() => import('./pages/WatchlistPage').then((m) => ({ default: m.WatchlistPage })));
const MarketTodayPage = lazy(() => import('./pages/MarketTodayPage').then((m) => ({ default: m.MarketTodayPage })));
const ThndrImportPage = lazy(() => import('./pages/ThndrImportPage').then((m) => ({ default: m.ThndrImportPage })));
const InvestmentReportsPage = lazy(() => import('./pages/InvestmentReportsPage').then((m) => ({ default: m.InvestmentReportsPage })));
const InvestmentIntelligencePage = lazy(() => import('./pages/InvestmentIntelligencePage').then((m) => ({ default: m.InvestmentIntelligencePage })));
const IntelligencePortfolioPage = lazy(() => import('./pages/IntelligencePortfolioPage').then((m) => ({ default: m.IntelligencePortfolioPage })));
const IntelligenceNewsItemPage = lazy(() => import('./pages/IntelligenceNewsItemPage').then((m) => ({ default: m.IntelligenceNewsItemPage })));
const IntelligenceNewsPage = lazy(() => import('./pages/IntelligenceNewsPage').then((m) => ({ default: m.IntelligenceNewsPage })));
const IntelligenceRiskPage = lazy(() => import('./pages/IntelligenceRiskPage').then((m) => ({ default: m.IntelligenceRiskPage })));
const IntelligencePerformancePage = lazy(() => import('./pages/IntelligencePerformancePage').then((m) => ({ default: m.IntelligencePerformancePage })));
const IntelligenceTradingPage = lazy(() => import('./pages/IntelligenceTradingPage').then((m) => ({ default: m.IntelligenceTradingPage })));
const IntelligenceStrategyLabPage = lazy(() => import('./pages/IntelligenceStrategyLabPage').then((m) => ({ default: m.IntelligenceStrategyLabPage })));
const IntelligenceScannerPage = lazy(() => import('./pages/IntelligenceScannerPage').then((m) => ({ default: m.IntelligenceScannerPage })));
const IntelligenceSettingsPage = lazy(() => import('./pages/IntelligenceSettingsPage').then((m) => ({ default: m.IntelligenceSettingsPage })));
const IntelligenceSignalPage = lazy(() => import('./pages/IntelligenceSignalPage').then((m) => ({ default: m.IntelligenceSignalPage })));
const IntelligenceStockPage = lazy(() => import('./pages/IntelligenceStockPage').then((m) => ({ default: m.IntelligenceStockPage })));
const InvestmentRewardsPage = lazy(() => import('./pages/InvestmentRewardsPage').then((m) => ({ default: m.InvestmentRewardsPage })));
const InvestmentSubscriptionsPage = lazy(() => import('./pages/InvestmentSubscriptionsPage').then((m) => ({ default: m.InvestmentSubscriptionsPage })));
const OfferingDetailPage = lazy(() => import('./pages/OfferingDetailPage').then((m) => ({ default: m.OfferingDetailPage })));
const SubscriptionApplicationPage = lazy(() => import('./pages/SubscriptionApplicationPage').then((m) => ({ default: m.SubscriptionApplicationPage })));
const InvestmentsPage = lazy(() => import('./pages/InvestmentsPage').then((m) => ({ default: m.InvestmentsPage })));
const RealizedReportPage = lazy(() => import('./pages/RealizedReportPage').then((m) => ({ default: m.RealizedReportPage })));
const PaydayPage = lazy(() => import('./pages/PaydayPage').then((m) => ({ default: m.PaydayPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const TransfersPage = lazy(() => import('./pages/TransfersPage').then((m) => ({ default: m.TransfersPage })));
const RecurringTransactionsPage = lazy(() => import('./pages/RecurringTransactionsPage').then((m) => ({ default: m.RecurringTransactionsPage })));
const WalletsPage = lazy(() => import('./pages/WalletsPage').then((m) => ({ default: m.WalletsPage })));
const ZakatPage = lazy(() => import('./pages/ZakatPage').then((m) => ({ default: m.ZakatPage })));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage').then((m) => ({ default: m.PrivacyPolicyPage })));
const AdminAnalyticsPage = lazy(() => import('./pages/admin/AdminAnalyticsPage').then((m) => ({ default: m.AdminAnalyticsPage })));
const AdminGamificationPage = lazy(() => import('./pages/admin/AdminGamificationPage').then((m) => ({ default: m.AdminGamificationPage })));
const AdminSecurityPage = lazy(() => import('./pages/admin/AdminSecurityPage').then((m) => ({ default: m.AdminSecurityPage })));
const AdminMarketPage = lazy(() => import('./pages/admin/AdminMarketPage').then((m) => ({ default: m.AdminMarketPage })));
const AdminSystemPage = lazy(() => import('./pages/admin/AdminSystemPage').then((m) => ({ default: m.AdminSystemPage })));
const AdminAnnouncementsPage = lazy(() => import('./pages/admin/AdminAnnouncementsPage').then((m) => ({ default: m.AdminAnnouncementsPage })));
const AdminUpdatesPage = lazy(() => import('./pages/admin/AdminUpdatesPage').then((m) => ({ default: m.AdminUpdatesPage })));
const AdminSmsTemplatesPage = lazy(() => import('./pages/admin/AdminSmsTemplatesPage').then((m) => ({ default: m.AdminSmsTemplatesPage })));
const AdminAppBannersPage = lazy(() => import('./pages/admin/AdminAppBannersPage').then((m) => ({ default: m.AdminAppBannersPage })));
const AdminBillingPage = lazy(() => import('./pages/admin/AdminBillingPage').then((m) => ({ default: m.AdminBillingPage })));
const ProgressPage = lazy(() => import('./pages/ProgressPage').then((m) => ({ default: m.ProgressPage })));
const StreakPage = lazy(() => import('./pages/StreakPage').then((m) => ({ default: m.StreakPage })));
const AiAssistantPage = lazy(() => import('./pages/AiAssistantPage').then((m) => ({ default: m.AiAssistantPage })));
const AdminOverviewPage = lazy(() => import('./pages/admin/AdminOverviewPage').then((m) => ({ default: m.AdminOverviewPage })));
const AdminUserDetailPage = lazy(() => import('./pages/admin/AdminUserDetailPage').then((m) => ({ default: m.AdminUserDetailPage })));
const AdminUsersPage = lazy(() => import('./pages/admin/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage })));
import { AdminForbidden } from './features/admin/ui';
import { AuthProvider, PublicOnly, RequireAdmin, RequireAuth } from './state/auth';
import { ConfigGate } from './state/config';
import { PeriodProvider } from './state/period';
import { t } from '@pfm/shared';
import { SplashScreen } from './components/brand/SplashScreen';

const queryClient: QueryClient = new QueryClient({
  // Any saved change can earn XP or move a challenge, and any recorded transaction can change the salary
  // plan (received, paid, a recurring occurrence): refresh both after every mutation.
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gamification'] });
      void queryClient.invalidateQueries({ queryKey: ['payday'] });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Don't retry business/validation errors; retry transient failures once.
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 1,
    },
  },
});

/** Screens not built yet get a placeholder that explains what they will do. */
const PLACEHOLDERS = ALL_NAV_ITEMS.filter((i) => !i.ready);

function NotFound() {
  return (
    <Card>
      <EmptyState
        title={t('الصفحة غير موجودة')}
        description={t('ربما تم نقل الصفحة أو أن الرابط غير صحيح.')}
        action={
          <Link to={APP_HOME} className="text-sm font-medium text-brand-700 hover:underline">
            {t('العودة إلى لوحة التحكم')}
          </Link>
        }
      />
    </Card>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <IconTooltips />
          <UnsavedChangesGuard />
          <MfaPrompt />
          <SplashScreen />
          <ScrollManager />
          <Suspense fallback={<Spinner />}>
            <Routes>
              {/* Public: sign-in flows only. Signed-in visitors are sent to the app. */}
              <Route element={<PublicOnly />}>
                <Route path="login" element={<LoginPage />} />
                <Route path="register" element={<RegisterPage />} />
                <Route path="forgot-password" element={<ForgotPasswordPage />} />
              </Route>
              {/* Reachable signed in or out: a reset link may be opened on a device that is signed in. */}
              <Route path="reset-password" element={<ResetPasswordPage />} />
              <Route path="verify-email" element={<VerifyEmailPage />} />
              {/* Readable before signing up and from inside the app. */}
              <Route path="privacy" element={<PrivacyPolicyPage />} />
              <Route path="guide" element={publicPage(<GuidePage />)} />
              <Route path="guide/:topicId" element={publicPage(<GuidePage />)} />
              {/* The public landing page, for everyone (signed-in visitors get a way into the app). */}
              <Route index element={publicPage(<LandingPage />)} />
              {/* The app lives at /app; its pages keep their own paths (/wallets, /budget…), so saved
                  notification links, e-mail links, the widget's deep links and bookmarks keep working.
                  /app/<page> is accepted too and forwards to /<page>. */}
              <Route path="app/*" element={<AppAlias />} />

              {/* Everything else requires a signed-in account. */}
              <Route element={<RequireAuth />}>
                {/* First-run wizard: full screen, outside the app shell. */}
                <Route path="onboarding" element={<OnboardingPage />} />
                {/* An AI client's request to connect to the account (OAuth consent for the MCP server): full screen. */}
                <Route path="oauth/authorize" element={<OAuthAuthorizePage />} />
                <Route element={<PrivateApp />}>
                  <Route path="app" element={<DashboardPage />} />
                  <Route path="current-month" element={<CurrentMonthPage />} />
                  <Route path="income" element={<IncomePage />} />
                  <Route path="expenses" element={<ExpensesPage />} />
                  <Route path="settings/*" element={<SettingsPage />} />
                  <Route path="help" element={<HelpPage />} />
                  <Route path="notifications" element={<NotificationsPage />} />
                  <Route path="activity" element={<ActivityPage />} />
                  <Route path="updates" element={<UpdatesPage />} />
                  <Route path="subscription" element={<SubscriptionPage />} />
                  <Route path="referrals" element={<ReferralsPage />} />
                  <Route path="import-export" element={<ImportExportPage />} />
                  <Route path="progress" element={<ProgressPage />} />
                  <Route path="progress/streak" element={<StreakPage />} />
                  <Route path="ai-assistant" element={<AiAssistantPage />} />
                  <Route path="associations" element={<AssociationsPage />} />
                  <Route path="budget" element={<BudgetPage />} />
                  <Route path="income-planning" element={<IncomePlanningPage />} />
                  <Route path="payday" element={<PaydayPage />} />
                  <Route path="calendar" element={<CalendarPage />} />
                  <Route path="life-events" element={<LifeEventsPage />} />
                  {/* Savings goals were retired for the Life Events Planner (their records stay in the database, untouched). */}
                  <Route path="goals" element={<Navigate to="/life-events" replace />} />
                  <Route path="gold" element={<GoldPage />} />
                  <Route path="gold/report" element={<GoldReportPage />} />
                  <Route path="certificates" element={<CertificatesPage />} />
                  <Route path="assets" element={<AssetsPage />} />
                  <Route path="assets/:id" element={<AssetDetailPage />} />
                  <Route path="zakat" element={<ZakatPage />} />
                  <Route path="investments" element={<InvestmentsPage />} />
                  <Route path="investments/goals" element={<InvestmentGoalsPage />} />
                  <Route path="investments/market" element={<MarketTodayPage />} />
                  <Route path="investments/prices" element={<MarketDataPage />} />
                  <Route path="investments/calendar" element={<MarketCalendarPage />} />
                  <Route path="investments/watchlist" element={<WatchlistPage />} />
                  <Route path="investments/reports" element={<InvestmentReportsPage />} />
                  <Route path="investments/intelligence" element={<InvestmentIntelligencePage />} />
                  <Route path="investments/intelligence/portfolios/:id" element={<IntelligencePortfolioPage />} />
                  <Route path="investments/intelligence/stocks/:id" element={<IntelligenceStockPage />} />
                  <Route path="investments/intelligence/settings" element={<IntelligenceSettingsPage />} />
                  <Route path="investments/intelligence/scanner" element={<IntelligenceScannerPage />} />
                  <Route path="investments/intelligence/scanner/stocks/:id" element={<IntelligenceSignalPage />} />
                  <Route path="investments/intelligence/risk" element={<IntelligenceRiskPage />} />
                  <Route path="investments/intelligence/performance" element={<IntelligencePerformancePage />} />
                  <Route path="investments/intelligence/trading" element={<IntelligenceTradingPage />} />
                  <Route path="investments/intelligence/strategy-lab" element={<IntelligenceStrategyLabPage />} />
                  <Route path="investments/intelligence/news" element={<IntelligenceNewsPage />} />
                  <Route path="investments/intelligence/news/:key" element={<IntelligenceNewsItemPage />} />
                  <Route path="investments/rewards" element={<InvestmentRewardsPage />} />
                  <Route path="investments/realized" element={<RealizedReportPage />} />
                  <Route path="investments/actions" element={<InvestmentActionsPage />} />
                  <Route path="investments/subscriptions" element={<InvestmentSubscriptionsPage />} />
                  <Route path="investments/subscriptions/offerings/:id" element={<OfferingDetailPage />} />
                  <Route path="investments/subscriptions/applications/:id" element={<SubscriptionApplicationPage />} />
                  <Route path="investments/clouds" element={<InvestmentCloudsPage />} />
                  <Route path="investments/:id" element={<InvestmentDetailPage />} />
                  <Route path="investments/:id/thndr" element={<ThndrImportPage />} />
                  <Route path="reports/monthly" element={<MonthlyReportPage />} />
                  <Route path="reports/annual" element={<AnnualReportPage />} />
                  <Route path="reports/financial" element={<FinancialReportPage />} />
                  <Route path="reports/liquidity" element={<LiquidityPage />} />
                  <Route path="wallets" element={<WalletsPage />} />
                  <Route path="transfers" element={<TransfersPage />} />
                  <Route path="recurring-transactions" element={<RecurringTransactionsPage />} />
                  <Route path="loans" element={<SettlementsPage key="loan" kind="loan" />} />
                  <Route path="debts" element={<SettlementsPage key="debt" kind="debt" />} />
                  <Route path="credit-cards" element={<CreditCardsPage />} />
                  <Route path="credit-cards/installments" element={<CreditCardInstallmentsPage />} />
                  <Route path="credit-cards/installments/:id" element={<InstallmentPlanPage />} />
                  <Route path="credit-cards/:id" element={<CreditCardDetailPage />} />
                  <Route path="freelance" element={<FreelanceOverviewPage />} />
                  <Route path="freelance/clients" element={<FreelanceClientsPage />} />
                  <Route path="freelance/clients/:id" element={<FreelanceClientDetailPage />} />
                  <Route path="freelance/projects" element={<FreelanceProjectsPage />} />
                  <Route path="freelance/projects/:id" element={<FreelanceProjectDetailPage />} />
                  <Route path="freelance/payments" element={<FreelancePaymentsPage />} />
                  <Route path="freelance/tags" element={<FreelanceTagsPage />} />
                  {/* Platform administration (role checked again by the API on every request). */}
                  <Route path="admin" element={<RequireAdmin forbidden={<AdminForbidden />} />}>
                    <Route index element={<AdminOverviewPage />} />
                    <Route path="analytics" element={<AdminAnalyticsPage />} />
                    <Route path="gamification" element={<AdminGamificationPage />} />
                    <Route path="security" element={<AdminSecurityPage />} />
                    <Route path="market" element={<AdminMarketPage />} />
                    <Route path="system" element={<AdminSystemPage />} />
                    <Route path="announcements" element={<AdminAnnouncementsPage />} />
                    <Route path="updates" element={<AdminUpdatesPage />} />
                    <Route path="sms-templates" element={<AdminSmsTemplatesPage />} />
                    <Route path="app-banners" element={<AdminAppBannersPage />} />
                    <Route path="billing" element={<AdminBillingPage />} />
                    <Route path="users" element={<AdminUsersPage />} />
                    <Route path="users/:id" element={<AdminUserDetailPage />} />
                  </Route>
                  {PLACEHOLDERS.map((item) => (
                    <Route key={item.path} path={item.path.slice(1)} element={<ComingSoonPage item={item} />} />
                  ))}
                  <Route path="*" element={<NotFound />} />
                </Route>
              </Route>
            </Routes>
          </Suspense>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

/** /app/wallets → /wallets (query and hash kept). */
function AppAlias() {
  const rest = useParams()['*'] ?? '';
  const { search, hash } = useLocation();
  return <Navigate to={`/${rest}${search}${hash}`} replace />;
}

/** The signed-in app: system settings (timezone) loaded first, then the shell with the selected month. */
function PrivateApp() {
  return (
    <ConfigGate>
      <PeriodProvider>
        <AppShell />
      </PeriodProvider>
    </ConfigGate>
  );
}
