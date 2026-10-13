import type {
  CloudDetail,
  CloudsOverview,
  CorporateActionDetail,
  CorporateActionPreview,
  CorporateActionsView,
  InvestmentAlert,
  InvestmentConcentrationView,
  InvestmentGoal,
  InvestmentRealizedReport,
  InvestmentDashboard,
  InvestmentDividendsView,
  InvestmentJournalEntry,
  InvestmentPerformanceAnalysis,
  InvestmentPortfolioDetail,
  InvestmentPriceHistory,
  InvestmentRebalanceView,
  InvestmentReinvestmentAnalysis,
  InvestmentScenario,
  InvestmentsOverview,
  MarketDataStatus,
  MarketNewsView,
  MarketSecurity,
  StockPointsHistory,
  StockRewardsView,
} from '@pfm/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const INVESTMENTS_KEY = 'investments';

export const useInvestments = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'overview'], queryFn: () => api.get<InvestmentsOverview>('/investments') });

export const usePortfolio = (id: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'portfolio', id], queryFn: () => api.get<InvestmentPortfolioDetail>(`/investments/portfolios/${id}`), enabled: Number.isInteger(id) && id > 0 });

export const useSecuritySearch = (q: string, enabled: boolean) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'securities', q],
    queryFn: () => api.get<{ results: MarketSecurity[]; market: MarketDataStatus }>('/investments/securities', { q }),
    enabled: enabled && q.trim().length > 0,
    staleTime: 60_000,
  });

export const usePriceHistory = (assetId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'price-history', assetId], queryFn: () => api.get<InvestmentPriceHistory>(`/investments/assets/${assetId}/price-history`) });

/** Price alerts (all portfolios, or one). */
export const useAlerts = (portfolioId?: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'alerts', portfolioId ?? 'all'], queryFn: () => api.get<InvestmentAlert[]>('/investments/alerts', portfolioId ? { portfolioId } : undefined) });

/** The dashboard's investment widget (one request; same totals as the stock page). */
export const useInvestmentDashboard = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'dashboard'], queryFn: () => api.get<InvestmentDashboard>('/investments/dashboard') });

export const useDividends = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'dividends', portfolioId], queryFn: () => api.get<InvestmentDividendsView>(`/investments/portfolios/${portfolioId}/dividends`) });

export const useJournal = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'journal', portfolioId], queryFn: () => api.get<InvestmentJournalEntry[]>(`/investments/portfolios/${portfolioId}/journal`) });

export const useScenarios = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'scenarios', portfolioId], queryFn: () => api.get<InvestmentScenario[]>(`/investments/portfolios/${portfolioId}/scenarios`) });

export const useRebalance = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'rebalance', portfolioId], queryFn: () => api.get<InvestmentRebalanceView>(`/investments/portfolios/${portfolioId}/rebalance`) });

export const useAnalysis = (portfolioId: number, range: { from?: string; to?: string } = {}) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'analysis', portfolioId, range.from ?? '', range.to ?? ''],
    queryFn: () => api.get<InvestmentPerformanceAnalysis>(`/investments/portfolios/${portfolioId}/analysis`, { from: range.from || undefined, to: range.to || undefined }),
  });

export const useReinvestment = (portfolioId: number, f: { from?: string; to?: string; wholeShares: boolean }) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'reinvestment', portfolioId, f.from ?? '', f.to ?? '', f.wholeShares],
    queryFn: () => api.get<InvestmentReinvestmentAnalysis>(`/investments/portfolios/${portfolioId}/reinvestment`, { from: f.from || undefined, to: f.to || undefined, wholeShares: String(f.wholeShares) }),
  });

export const useNews = (f: { portfolioId?: number; symbol?: string; from?: string; to?: string } = {}) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'news', f.portfolioId ?? '', f.symbol ?? '', f.from ?? '', f.to ?? ''],
    queryFn: () => api.get<MarketNewsView>('/investments/news', { portfolioId: f.portfolioId, symbol: f.symbol || undefined, from: f.from || undefined, to: f.to || undefined }),
    staleTime: 5 * 60_000,
  });

/** Investment goals, each measured from the current figures. */
export const useGoals = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'goals'], queryFn: () => api.get<InvestmentGoal[]>('/investments/goals') });

export interface RealizedFilters {
  portfolioId?: number;
  assetId?: number;
  from?: string;
  to?: string;
  result?: 'all' | 'profit' | 'loss';
}
const realizedParams = (f: RealizedFilters) => ({ portfolioId: f.portfolioId, assetId: f.assetId, from: f.from || undefined, to: f.to || undefined, result: f.result && f.result !== 'all' ? f.result : undefined });

export const useRealized = (f: RealizedFilters) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'realized', f.portfolioId ?? '', f.assetId ?? '', f.from ?? '', f.to ?? '', f.result ?? 'all'],
    queryFn: () => api.get<InvestmentRealizedReport>('/investments/realized', realizedParams(f)),
    placeholderData: (prev) => prev,
  });

/** The CSV of exactly the same filters (downloaded with the session cookie). */
export function realizedCsvUrl(f: RealizedFilters): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(realizedParams(f))) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return `/api/investments/realized/export.csv${s ? `?${s}` : ''}`;
}

/** One portfolio's concentration and alerts (checked against the current figures on the server). */
export const useConcentration = (portfolioId: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'concentration', portfolioId], queryFn: () => api.get<InvestmentConcentrationView>(`/investments/portfolios/${portfolioId}/concentration`) });

export interface CorporateActionFilters {
  portfolioId?: number;
  assetId?: number;
  kind?: string;
  group?: string;
  from?: string;
  to?: string;
}

/** The corporate-actions history (actions and cash dividend records) with filters. */
export const useCorporateActions = (f: CorporateActionFilters) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'corporate-actions', f.portfolioId ?? '', f.assetId ?? '', f.kind ?? '', f.group ?? '', f.from ?? '', f.to ?? ''],
    queryFn: () => api.get<CorporateActionsView>('/investments/corporate-actions', { portfolioId: f.portfolioId, assetId: f.assetId, kind: f.kind || undefined, group: f.group || undefined, from: f.from || undefined, to: f.to || undefined }),
    placeholderData: (prev) => prev,
  });

export const useCorporateAction = (id: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'corporate-action', id], queryFn: () => api.get<CorporateActionDetail>(`/investments/corporate-actions/${id}`) });

/** What an action would do, computed by the server's engine (nothing saved). */
export const previewCorporateAction = (action: unknown, exceptId?: number) => api.post<CorporateActionPreview>(`/investments/corporate-actions/preview${exceptId ? `?exceptId=${exceptId}` : ''}`, { action });

/** Shares held at the end of a date (transactions and applied actions). */
export const heldOnDate = (assetId: number, date: string) => api.get<{ quantity: string }>(`/investments/assets/${assetId}/held`, { date });

type Detail = InvestmentPortfolioDetail;

/**
 * Stand-alone changes only touch investments; linked deposits / withdrawals
 * move wallet money, so wallets, the dashboard and reports refresh as well.
 */
function useRefreshingMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' }) });
}

export const useClouds = (portfolioId?: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'clouds', portfolioId ?? 'all'], queryFn: () => api.get<CloudsOverview>('/investments/clouds', portfolioId ? { portfolioId } : undefined) });

export const useCloud = (id: number) => useQuery({ queryKey: [INVESTMENTS_KEY, 'cloud', id], queryFn: () => api.get<CloudDetail>(`/investments/clouds/${id}`), enabled: id > 0 });

export function useInvestmentMutations() {
  return {
    createPortfolio: useRefreshingMutation((body: unknown) => api.post<Detail>('/investments/portfolios', body)),
    updatePortfolio: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/portfolios/${id}`, body)),
    setFundingMode: useRefreshingMutation(({ id, fundingMode }: { id: number; fundingMode: string }) => api.post<Detail>(`/investments/portfolios/${id}/funding-mode`, { fundingMode, confirm: true })),
    setValuationMode: useRefreshingMutation(({ id, valuationMode }: { id: number; valuationMode: string }) => api.post<Detail>(`/investments/portfolios/${id}/valuation-mode`, { valuationMode })),
    setStatus: useRefreshingMutation(({ id, status }: { id: number; status: string }) => api.post<Detail>(`/investments/portfolios/${id}/status`, { status })),
    removePortfolio: useRefreshingMutation((id: number) => api.delete(`/investments/portfolios/${id}`)),
    addAsset: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.post<{ assetId: number; portfolio: Detail }>(`/investments/portfolios/${portfolioId}/assets`, body)),
    updateAsset: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/assets/${id}`, body)),
    removeAsset: useRefreshingMutation((id: number) => api.delete<Detail>(`/investments/assets/${id}`)),
    record: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) =>
      api.post<{ transactionId: number; created: boolean; portfolio: Detail }>(`/investments/portfolios/${portfolioId}/transactions`, body),
    ),
    reverse: useRefreshingMutation(({ id, reason }: { id: number; reason: string }) => api.post<Detail>(`/investments/transactions/${id}/reverse`, { reason })),
    correct: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.post<{ transactionId: number; portfolio: Detail }>(`/investments/transactions/${id}/correct`, body)),
    updateNotes: useRefreshingMutation(({ id, notes }: { id: number; notes: string }) => api.put<Detail>(`/investments/transactions/${id}/notes`, { notes })),
    updatePrice: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/prices/${id}`, body)),
    updateValuation: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/valuations/${id}`, body)),
    setPrice: useRefreshingMutation(({ assetId, body }: { assetId: number; body: unknown }) => api.put<Detail>(`/investments/assets/${assetId}/price`, body)),
    removePrice: useRefreshingMutation((id: number) => api.delete<Detail>(`/investments/prices/${id}`)),
    setValuation: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.put<Detail>(`/investments/portfolios/${portfolioId}/valuations`, body)),
    removeValuation: useRefreshingMutation((id: number) => api.delete<Detail>(`/investments/valuations/${id}`)),
    setConcentrationLimit: useRefreshingMutation(({ id, limit }: { id: number; limit: string }) => api.post<Detail>(`/investments/portfolios/${id}/concentration-limit`, { limit })),
    createAlert: useRefreshingMutation((body: unknown) => api.post<{ alertId: number; alerts: InvestmentAlert[] }>('/investments/alerts', body)),
    updateAlert: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentAlert[]>(`/investments/alerts/${id}`, body)),
    setAlertEnabled: useRefreshingMutation(({ id, enabled }: { id: number; enabled: boolean }) => api.post<InvestmentAlert[]>(`/investments/alerts/${id}/enabled`, { enabled })),
    removeAlert: useRefreshingMutation((id: number) => api.delete(`/investments/alerts/${id}`)),
    // Dividends: only a confirmed receipt records money (a dividend transaction).
    createDividend: useRefreshingMutation((body: unknown) => api.post<{ dividendId: number; created: boolean; dividends: InvestmentDividendsView }>('/investments/dividends', body)),
    updateDividend: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentDividendsView>(`/investments/dividends/${id}`, body)),
    correctDividend: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.post<InvestmentDividendsView>(`/investments/dividends/${id}/correct`, body)),
    receiveDividend: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.post<InvestmentDividendsView>(`/investments/dividends/${id}/receive`, body)),
    undoDividend: useRefreshingMutation(({ id, reason }: { id: number; reason: string }) => api.post<InvestmentDividendsView>(`/investments/dividends/${id}/undo-receipt`, { reason })),
    removeDividend: useRefreshingMutation((id: number) => api.delete<InvestmentDividendsView>(`/investments/dividends/${id}`)),
    // Journal, scenarios and targets: notes and plans only.
    createJournal: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.post<{ entryId: number; journal: InvestmentJournalEntry[] }>(`/investments/portfolios/${portfolioId}/journal`, body)),
    updateJournal: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentJournalEntry[]>(`/investments/journal/${id}`, body)),
    removeJournal: useRefreshingMutation((id: number) => api.delete<InvestmentJournalEntry[]>(`/investments/journal/${id}`)),
    createScenario: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.post<{ scenarioId: number; scenarios: InvestmentScenario[] }>(`/investments/portfolios/${portfolioId}/scenarios`, body)),
    updateScenario: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentScenario[]>(`/investments/scenarios/${id}`, body)),
    removeScenario: useRefreshingMutation((id: number) => api.delete<InvestmentScenario[]>(`/investments/scenarios/${id}`)),
    savePlan: useRefreshingMutation(({ portfolioId, body }: { portfolioId: number; body: unknown }) => api.put<InvestmentRebalanceView>(`/investments/portfolios/${portfolioId}/rebalance`, body)),
    // Goals: definitions only (progress is computed).
    createGoal: useRefreshingMutation((body: unknown) => api.post<{ goalId: number; goals: InvestmentGoal[] }>('/investments/goals', body)),
    updateGoal: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentGoal[]>(`/investments/goals/${id}`, body)),
    goalAction: useRefreshingMutation(({ id, action }: { id: number; action: 'lock' | 'unlock' | 'archive' | 'restore' }) => api.post<InvestmentGoal[]>(`/investments/goals/${id}/action`, { action })),
    removeGoal: useRefreshingMutation((id: number) => api.delete(`/investments/goals/${id}`)),
    // Concentration: thresholds and acknowledging an alert.
    setConcentrationSettings: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<InvestmentConcentrationView>(`/investments/portfolios/${id}/concentration-settings`, body)),
    acknowledgeConcentration: useRefreshingMutation((id: number) => api.post<InvestmentConcentrationView>(`/investments/concentration-alerts/${id}/acknowledge`, {})),
    // Corporate actions: each change re-checks the whole history on the server.
    createAction: useRefreshingMutation((body: unknown) => api.post<{ actionId: number; created: boolean; action: CorporateActionDetail }>('/investments/corporate-actions', body)),
    updateAction: useRefreshingMutation(({ id, action }: { id: number; action: unknown }) => api.put<CorporateActionDetail>(`/investments/corporate-actions/${id}`, { action })),
    actionStep: useRefreshingMutation(({ id, step, body }: { id: number; step: 'apply' | 'unapply' | 'cancel' | 'allocation' | 'exercise' | 'undo-exercise'; body?: unknown }) =>
      api.post<CorporateActionDetail>(`/investments/corporate-actions/${id}/${step}`, body ?? {}),
    ),
    cancelDividend: useRefreshingMutation(({ id, reason }: { id: number; reason: string }) => api.post<InvestmentDividendsView>(`/investments/dividends/${id}/cancel`, { reason })),
    // Clouds: every figure is recomputed on the server from the transactions and the rate history.
    createCloud: useRefreshingMutation((body: unknown) => api.post<{ cloudId: number; created: boolean; cloud: CloudDetail }>('/investments/clouds', body)),
    updateCloud: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<CloudDetail>(`/investments/clouds/${id}`, body)),
    cloudRate: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.post<CloudDetail>(`/investments/clouds/${id}/rate`, body)),
    cloudMove: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.post<{ transactionId: number; cloud: CloudDetail }>(`/investments/clouds/${id}/transactions`, body)),
    reverseCloudMove: useRefreshingMutation(({ id, reason }: { id: number; reason: string }) => api.post<CloudDetail>(`/investments/cloud-transactions/${id}/reverse`, { reason })),
    cloudStatus: useRefreshingMutation(({ id, status }: { id: number; status: 'active' | 'archived' }) => api.post<CloudDetail>(`/investments/clouds/${id}/status`, { status })),
    removeCloud: useRefreshingMutation((id: number) => api.delete(`/investments/clouds/${id}`)),
    removePlan: useRefreshingMutation((portfolioId: number) => api.delete<InvestmentRebalanceView>(`/investments/portfolios/${portfolioId}/rebalance`)),
  };
}

/** Stock-market tasks, challenges, achievements and points (the server evaluates and awards on each read). */
export const useStockRewards = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'rewards'], queryFn: () => api.get<StockRewardsView>('/investments/rewards') });

export type StockRewardsSummary = Pick<StockRewardsView, 'summary' | 'newlyAwarded'> & {
  recentAchievements: { id: string; title: string; icon: string; occurredAt: string }[];
};
export const useStockRewardsSummary = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'rewards-summary'], queryFn: () => api.get<StockRewardsSummary>('/investments/rewards/summary') });

/** The points ledger, newest first, page by page. */
export const useStockPointsHistory = (enabled: boolean) =>
  useInfiniteQuery({
    queryKey: [INVESTMENTS_KEY, 'rewards-history'],
    queryFn: ({ pageParam }) => api.get<StockPointsHistory>('/investments/rewards/history', { limit: 30, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    enabled,
  });
