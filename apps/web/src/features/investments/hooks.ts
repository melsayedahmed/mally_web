import type {
  DecisionReport,
  CommandCenter,
  ScannerResult,
  SignalDetail,
  PortfolioIntelligence,
  ProposalImpact,
  RiskReport,
  MarketIntelDetail,
  MarketIntelView,
  StockAnalysis,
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
  ApplicationDetail,
  ApplicationsQuery,
  CatalogOffering,
  OfferingDetail,
  OfferingListItem,
  OfferingState,
  OfferingsQuery,
  RightsPositionView,
  SubscriptionCashRow,
  SubscriptionsOverview,
  MarketBenchmarkId,
  MarketIndexHistory,
  IntradaySession,
  MarketIndexManualCloseInput,
  InvestmentPriceRecord,
  Paged,
} from '@pfm/shared';
import { t as tl } from '@pfm/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';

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
/** An index's stored closes (reference data: no investment change invalidates it). */
export const useIndexHistory = (id: MarketBenchmarkId) =>
  useQuery({ queryKey: ['market-index-history', id], queryFn: () => api.get<MarketIndexHistory>(`/investments/indices/${id}/history`), staleTime: 5 * 60_000 });

/** An index's readings during the sessions of the last three months and its day values, by session (the day replay). */
export interface IndexIntraday {
  benchmark: MarketBenchmarkId;
  from: string;
  to: string;
  timezone: 'Africa/Cairo';
  openTime: string;
  closeTime: string;
  sessions: IntradaySession[];
  intradayDays: number;
  closeOnlyDays: number;
}
export const useIndexIntraday = (id: MarketBenchmarkId) =>
  useQuery({ queryKey: ['market-index-intraday', id], queryFn: () => api.get<IndexIntraday>(`/investments/indices/${id}/intraday`), staleTime: 60_000 });

/** Enter, correct or remove your own value of an index for a day; the chart updates from the response. */
export function useIndexCloseMutations(id: MarketBenchmarkId) {
  const qc = useQueryClient();
  const onSuccess = (data: MarketIndexHistory) => {
    qc.setQueryData(['market-index-history', id], data);
    void qc.invalidateQueries({ queryKey: ['market-index-intraday', id] });
  };
  return {
    setClose: useMutation({ mutationFn: (input: MarketIndexManualCloseInput) => api.put<MarketIndexHistory>(`/investments/indices/${id}/closes`, input), onSuccess }),
    removeClose: useMutation({ mutationFn: (date: string) => api.delete<MarketIndexHistory>(`/investments/indices/${id}/closes/${date}`), onSuccess }),
  };
}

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
export const useCommandCenter = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence'], queryFn: () => api.get<CommandCenter>('/investments/intelligence') });

export const usePortfolioIntelligence = (id: number | null) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'portfolio', id], queryFn: () => api.get<PortfolioIntelligence>(`/investments/portfolios/${id}/intelligence`), enabled: id !== null });

export const useStockAnalysis = (assetId: number, enabled = true) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'asset', assetId], queryFn: () => api.get<StockAnalysis>(`/investments/assets/${assetId}/intelligence`), enabled });

/** The market scanner: computed on request from recorded prices; reading it records nothing. */
export const useScanner = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'scanner'], queryFn: () => api.get<ScannerResult>('/investments/intelligence/scanner') });
export const useSignalDetail = (assetId: number, enabled = true) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'signals', assetId], queryFn: () => api.get<SignalDetail>(`/investments/assets/${assetId}/intelligence/signals`), enabled });

/** Market Intelligence & News: computed on request; reading it records nothing and earns nothing. */
/** The news page; with a search, the API also returns every stored story it finds (not only the newest ones). */
export const useMarketIntel = (search = '') =>
  useQuery({
    queryKey: search ? [INVESTMENTS_KEY, 'intelligence', 'news', 'search', search] : [INVESTMENTS_KEY, 'intelligence', 'news'],
    queryFn: () => api.get<MarketIntelView>('/investments/intelligence/news', search ? { q: search } : undefined),
    // While a search loads, keep showing the current list (still filtered on the page), never an empty flash.
    placeholderData: (prev) => prev,
  });
export const useMarketIntelDetail = (key: string | null) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'news', key], queryFn: () => api.get<MarketIntelDetail>(`/investments/intelligence/news/${key}`), enabled: key !== null });

/** Risk & Exit Manager: one portfolio's risk report, computed on request; reading it records nothing. */
export const useRiskReport = (portfolioId: number | null) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'risk', portfolioId], queryFn: () => api.get<RiskReport>(`/investments/portfolios/${portfolioId}/intelligence/risk`), enabled: portfolioId !== null });

export const useDecisionReport = (portfolioId: number | null) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'intelligence', 'decisions', portfolioId], queryFn: () => api.get<DecisionReport>(`/investments/portfolios/${portfolioId}/intelligence/decisions`), enabled: portfolioId !== null });

export interface ProposalQuery {
  assetId?: number;
  name?: string;
  quantity: string;
  price: string;
  fees?: string;
}

export const useInvestmentProposal = (portfolioId: number, query: ProposalQuery | null) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'intelligence', 'proposal', portfolioId, query],
    queryFn: () => api.get<ProposalImpact>(`/investments/portfolios/${portfolioId}/intelligence/proposal`, { ...query }),
    enabled: query !== null,
    retry: false,
  });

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

/** A recorded price page by page, newest first (the portfolio's, or one stock's). */
export const usePortfolioPrices = (portfolioId: number, opts: { assetId?: number; page: number; pageSize: number }) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'prices', portfolioId, opts.assetId ?? 'all', opts.page, opts.pageSize],
    queryFn: () => api.get<Paged<InvestmentPriceRecord>>(`/investments/portfolios/${portfolioId}/prices`, { ...opts }),
    placeholderData: keepPreviousData,
    enabled: portfolioId > 0,
  });

export function useInvestmentMutations() {
  const toast = useToast();
  /**
   * A price write: the price is saved whenever the answer is a success. When its follow-up (the portfolio's
   * figures and decision check) failed, it is run once more on its own — never the save — and only if that
   * fails too is the user told, accurately: saved, the figures will follow.
   */
  const priceWrite = async (method: 'PUT' | 'DELETE', path: string, body?: unknown): Promise<Detail | null> => {
    const answer = await api.send<Detail | null>(method, path, body);
    const retry = answer.followUp?.status === 'failed' || answer.followUp?.decisionCheck === 'failed' ? answer.followUp.retry : null;
    if (!retry) return answer.data;
    try {
      const again = await api.send<Detail | null>('POST', retry.replace(/^\/api/, ''));
      if (again.followUp?.status === 'done' && again.followUp.decisionCheck !== 'failed') return again.data;
    } catch {
      /* told below */
    }
    toast.info(tl('تم حفظ السعر، لكن تعذّر تحديث أرقام المحفظة الآن. ستُحدَّث عند فتحها مرة أخرى.'));
    return answer.data;
  };
  return {
    createPortfolio: useRefreshingMutation((body: unknown) => api.post<Detail>('/investments/portfolios', body)),
    updatePortfolio: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/portfolios/${id}`, body)),
    setFundingMode: useRefreshingMutation(({ id, fundingMode }: { id: number; fundingMode: string }) => api.post<Detail>(`/investments/portfolios/${id}/funding-mode`, { fundingMode, confirm: true })),
    setSettlementDays: useRefreshingMutation(({ id, settlementDays }: { id: number; settlementDays: number }) => api.post<Detail>(`/investments/portfolios/${id}/settlement-days`, { settlementDays })),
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
    updateFeeCategory: useRefreshingMutation(({ id, feeCategory }: { id: number; feeCategory: string | null }) => api.put<Detail>(`/investments/transactions/${id}/fee-category`, { feeCategory })),
    assignDividendStock: useRefreshingMutation(({ id, assetId }: { id: number; assetId: number }) => api.put<Detail>(`/investments/transactions/${id}/stock`, { assetId })),
    updatePrice: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => priceWrite('PUT', `/investments/prices/${id}`, body)),
    updateValuation: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<Detail>(`/investments/valuations/${id}`, body)),
    setPrice: useRefreshingMutation(({ assetId, body }: { assetId: number; body: unknown }) => priceWrite('PUT', `/investments/assets/${assetId}/price`, body)),
    // Deleting a price that is already gone (a retry after a lost answer) is done, not an error.
    removePrice: useRefreshingMutation((id: number) =>
      priceWrite('DELETE', `/investments/prices/${id}`).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }),
    ),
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
    // Your exit rules only: never a trade, a quantity or a price.
    setExitRules: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<DecisionReport>(`/investments/portfolios/${id}/exit-rules`, body)),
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

// ---------------------------------------------------------------- subscriptions (IPOs, offerings, rights issues)

type Filters<T> = Partial<Record<keyof T, string | number | undefined>>;
export const useOfferings = (f: Filters<OfferingsQuery> = {}) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'offerings', f], queryFn: () => api.get<OfferingListItem[]>('/investments/offerings', f) });
export const useOffering = (id: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'offering', id], queryFn: () => api.get<OfferingDetail>(`/investments/offerings/${id}`), enabled: Number.isInteger(id) && id > 0 });
export const useCatalogOffering = (id: number | null) =>
  useQuery({
    queryKey: [INVESTMENTS_KEY, 'catalog-offering', id],
    queryFn: () => api.get<{ offering: CatalogOffering; state: OfferingState; followedId: number | null }>(`/investments/offerings/catalog/${id}`),
    enabled: id !== null && id > 0,
  });
export const useSubscriptionsOverview = (f: Filters<ApplicationsQuery> = {}) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'subscriptions', f], queryFn: () => api.get<SubscriptionsOverview>('/investments/subscriptions/overview', f) });
export const useApplication = (id: number) =>
  useQuery({ queryKey: [INVESTMENTS_KEY, 'application', id], queryFn: () => api.get<ApplicationDetail>(`/investments/subscriptions/applications/${id}`), enabled: Number.isInteger(id) && id > 0 });
export const useSubscriptionCash = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'subscription-cash'], queryFn: () => api.get<SubscriptionCashRow[]>('/investments/subscriptions/cash') });
export const useRightsPositions = () => useQuery({ queryKey: [INVESTMENTS_KEY, 'rights'], queryFn: () => api.get<RightsPositionView[]>('/investments/rights') });

export type ApplicationStep =
  | 'submit'
  | 'cancel'
  | 'reject'
  | 'payments'
  | 'refunds'
  | 'charges'
  | 'allocations'
  | 'allocation-final'
  | 'allocation-final/undo'
  | 'complete'
  | 'reopen'
  | 'review';

/** Every change answers with the fresh detail; all investment queries refresh (holdings, cash, points…). */
export function useSubscriptionMutations() {
  return {
    createOffering: useRefreshingMutation((body: unknown) => api.post<{ offeringId: number; created: boolean; offering: OfferingDetail }>('/investments/offerings', body)),
    updateOffering: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<OfferingDetail>(`/investments/offerings/${id}`, body)),
    offeringStep: useRefreshingMutation(({ id, step, body }: { id: number; step: 'phase' | 'sync'; body?: unknown }) => api.post<OfferingDetail>(`/investments/offerings/${id}/${step}`, body ?? {})),
    removeOffering: useRefreshingMutation((id: number) => api.delete(`/investments/offerings/${id}`)),
    followCatalog: useRefreshingMutation((catalogId: number) => api.post<{ offeringId: number; created: boolean; offering: OfferingDetail }>(`/investments/offerings/catalog/${catalogId}/follow`, {})),
    recordEntitlement: useRefreshingMutation(({ offeringId, body }: { offeringId: number; body: unknown }) =>
      api.post<{ actionId: number; rights: RightsPositionView }>(`/investments/offerings/${offeringId}/entitlement`, body),
    ),
    createApplication: useRefreshingMutation((body: unknown) => api.post<{ applicationId: number; created: boolean; application: ApplicationDetail }>('/investments/subscriptions/applications', body)),
    updateApplication: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<ApplicationDetail>(`/investments/subscriptions/applications/${id}`, body)),
    removeApplication: useRefreshingMutation((id: number) => api.delete(`/investments/subscriptions/applications/${id}`)),
    applicationStep: useRefreshingMutation(({ id, step, body }: { id: number; step: ApplicationStep; body?: unknown }) => api.post<ApplicationDetail>(`/investments/subscriptions/applications/${id}/${step}`, body ?? {})),
    undoCash: useRefreshingMutation(({ id, transactionId, reason }: { id: number; transactionId: number; reason: string }) =>
      api.post<ApplicationDetail>(`/investments/subscriptions/applications/${id}/cash/${transactionId}/undo`, { reason }),
    ),
    allocationStep: useRefreshingMutation(({ id, step, body }: { id: number; step: 'deliver' | 'link' | 'undo-delivery' | 'void'; body: unknown }) =>
      api.post<ApplicationDetail>(`/investments/subscriptions/allocations/${id}/${step}`, body),
    ),
    rightsStep: useRefreshingMutation(({ id, step, body }: { id: number; step: 'sell' | 'expire' | 'adjust' | 'eligibility'; body: unknown }) => api.post<RightsPositionView>(`/investments/rights/${id}/${step}`, body)),
    rightsTerms: useRefreshingMutation(({ id, body }: { id: number; body: unknown }) => api.put<RightsPositionView>(`/investments/rights/${id}/terms`, body)),
    voidMovement: useRefreshingMutation(({ id, reason }: { id: number; reason: string }) => api.post<RightsPositionView>(`/investments/rights/movements/${id}/void`, { reason })),
  };
}
