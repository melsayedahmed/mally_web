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
import { ActivityPage } from './pages/ActivityPage';
import { CalendarPage } from './pages/CalendarPage';
import { LifeEventsPage } from './pages/LifeEventsPage';
import { AnnualReportPage } from './pages/AnnualReportPage';
import { FinancialReportPage } from './pages/FinancialReportPage';
import { AssociationsPage } from './pages/AssociationsPage';
import { BudgetPage } from './pages/BudgetPage';
import { CertificatesPage } from './pages/CertificatesPage';
import { AssetDetailPage } from './pages/AssetDetailPage';
import { AssetsPage } from './pages/AssetsPage';
import { CurrentMonthPage } from './pages/CurrentMonthPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExpensesPage } from './pages/ExpensesPage';
import { GoldPage } from './pages/GoldPage';
import { GoldReportPage } from './pages/GoldReportPage';
import { HelpPage } from './pages/HelpPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { UpdatesPage } from './pages/UpdatesPage';
import { SubscriptionPage } from './pages/SubscriptionPage';
import { ReferralsPage } from './pages/ReferralsPage';
import { ImportExportPage } from './pages/ImportExportPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OAuthAuthorizePage } from './pages/OAuthAuthorizePage';
import { IncomePage } from './pages/IncomePage';
import { IncomePlanningPage } from './pages/IncomePlanningPage';
import { MonthlyReportPage } from './pages/MonthlyReportPage';
import { CreditCardDetailPage } from './pages/CreditCardDetailPage';
import { FreelanceClientDetailPage, FreelanceClientsPage } from './pages/freelance/FreelanceClientsPage';
import { FreelanceOverviewPage } from './pages/freelance/FreelanceOverviewPage';
import { FreelancePaymentsPage, FreelanceTagsPage } from './pages/freelance/FreelancePaymentsPage';
import { FreelanceProjectDetailPage } from './pages/freelance/FreelanceProjectDetailPage';
import { FreelanceProjectsPage } from './pages/freelance/FreelanceProjectsPage';
import { CreditCardInstallmentsPage } from './pages/CreditCardInstallmentsPage';
import { InstallmentPlanPage } from './pages/InstallmentPlanPage';
import { CreditCardsPage } from './pages/CreditCardsPage';
import { InvestmentActionsPage } from './pages/InvestmentActionsPage';
import { InvestmentCloudsPage } from './pages/InvestmentCloudsPage';
import { InvestmentDetailPage } from './pages/InvestmentDetailPage';
import { InvestmentGoalsPage } from './pages/InvestmentGoalsPage';
import { MarketDataPage } from './pages/MarketDataPage';
import { MarketCalendarPage } from './pages/MarketCalendarPage';
import { WatchlistPage } from './pages/WatchlistPage';
import { ThndrImportPage } from './pages/ThndrImportPage';
import { InvestmentReportsPage } from './pages/InvestmentReportsPage';
import { InvestmentIntelligencePage } from './pages/InvestmentIntelligencePage';
import { IntelligencePortfolioPage } from './pages/IntelligencePortfolioPage';
import { IntelligenceNewsItemPage } from './pages/IntelligenceNewsItemPage';
import { IntelligenceNewsPage } from './pages/IntelligenceNewsPage';
import { IntelligenceRiskPage } from './pages/IntelligenceRiskPage';
import { IntelligencePerformancePage } from './pages/IntelligencePerformancePage';
import { IntelligenceTradingPage } from './pages/IntelligenceTradingPage';
import { IntelligenceStrategyLabPage } from './pages/IntelligenceStrategyLabPage';
import { IntelligenceScannerPage } from './pages/IntelligenceScannerPage';
import { IntelligenceSettingsPage } from './pages/IntelligenceSettingsPage';
import { IntelligenceSignalPage } from './pages/IntelligenceSignalPage';
import { IntelligenceStockPage } from './pages/IntelligenceStockPage';
import { InvestmentRewardsPage } from './pages/InvestmentRewardsPage';
import { InvestmentSubscriptionsPage } from './pages/InvestmentSubscriptionsPage';
import { OfferingDetailPage } from './pages/OfferingDetailPage';
import { SubscriptionApplicationPage } from './pages/SubscriptionApplicationPage';
import { InvestmentsPage } from './pages/InvestmentsPage';
import { RealizedReportPage } from './pages/RealizedReportPage';
import { PaydayPage } from './pages/PaydayPage';
import { SettingsPage } from './pages/SettingsPage';
import { TransfersPage } from './pages/TransfersPage';
import { RecurringTransactionsPage } from './pages/RecurringTransactionsPage';
import { WalletsPage } from './pages/WalletsPage';
import { ZakatPage } from './pages/ZakatPage';
import { SettlementsPage } from './features/settlements/SettlementsPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage';

// The public site (landing page and guide) loads on its own, so the app's bundle doesn't carry it.
const LandingPage = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })));
const GuidePage = lazy(() => import('./pages/GuidePage').then((m) => ({ default: m.GuidePage })));
const publicPage = (page: React.ReactNode) => <Suspense fallback={<Spinner />}>{page}</Suspense>;
import { AdminForbidden } from './features/admin/ui';
import { AdminAnalyticsPage } from './pages/admin/AdminAnalyticsPage';
import { AdminGamificationPage } from './pages/admin/AdminGamificationPage';
import { AdminSecurityPage } from './pages/admin/AdminSecurityPage';
import { AdminMarketPage } from './pages/admin/AdminMarketPage';
import { AdminSystemPage } from './pages/admin/AdminSystemPage';
import { AdminAnnouncementsPage } from './pages/admin/AdminAnnouncementsPage';
import { AdminUpdatesPage } from './pages/admin/AdminUpdatesPage';
import { AdminSmsTemplatesPage } from './pages/admin/AdminSmsTemplatesPage';
import { AdminAppBannersPage } from './pages/admin/AdminAppBannersPage';
import { AdminBillingPage } from './pages/admin/AdminBillingPage';
import { ProgressPage } from './pages/ProgressPage';
import { StreakPage } from './pages/StreakPage';
import { AiAssistantPage } from './pages/AiAssistantPage';
import { AdminOverviewPage } from './pages/admin/AdminOverviewPage';
import { AdminUserDetailPage } from './pages/admin/AdminUserDetailPage';
import { AdminUsersPage } from './pages/admin/AdminUsersPage';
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
