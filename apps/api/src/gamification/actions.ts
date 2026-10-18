/**
 * Which successful requests are meaningful financial actions — the one map
 * from the API's routes to gamification. Derived from the matched route and
 * the server's own response, never from anything the client claims.
 *
 * - `action`: the xp_rules action to award (amount, scope and caps are in the database).
 * - `ref`: the table of the created record (its id comes from the response —
 *   `data.id`, or the field `refId` names; award_xp() checks it exists and
 *   belongs to the user).
 * - `feature`: counts as a meaningful activity for the day (streak, challenges).
 *   Deleting is never rewarded and never counts as activity.
 */
export interface GamificationEvent {
  action?: string;
  refType?: string;
  refId?: string;
  feature?: string;
}

interface RouteRule {
  action?: string;
  ref?: string;
  /** The response field holding the record's id, when it isn't `id` (a dotted path for a nested one). */
  refId?: string;
  feature: string;
  /** Award only when this returns true for the response data. */
  when?: (data: Record<string, unknown>) => boolean;
}

const RULES: Record<string, RouteRule> = {
  'POST /api/income': { action: 'income_created', ref: 'income_transactions', feature: 'transactions' },
  'PATCH /api/income/:id': { feature: 'transactions' },
  'POST /api/expenses': { action: 'expense_created', ref: 'expense_transactions', feature: 'transactions' },
  'PATCH /api/expenses/:id': { feature: 'transactions' },
  'POST /api/transfers': { action: 'transfer_created', ref: 'wallet_transfers', feature: 'transactions' },
  'PATCH /api/transfers/:id': { feature: 'transactions' },
  'POST /api/loans': { action: 'loan_created', ref: 'loans', feature: 'settlements' },
  'POST /api/loans/:id/repayments': { feature: 'settlements' },
  'POST /api/debts': { action: 'debt_created', ref: 'debts', feature: 'settlements' },
  'POST /api/debts/:id/repayments': { feature: 'settlements' },
  'POST /api/wallets': { action: 'wallet_created', ref: 'wallets', feature: 'accounts' },
  'PATCH /api/wallets/:id': { feature: 'accounts' },
  'POST /api/categories': { action: 'category_created', ref: 'expense_categories', feature: 'organizing' },
  'POST /api/gold': { action: 'gold_created', ref: 'gold_transactions', feature: 'investments' },
  'PATCH /api/gold/:id': { feature: 'investments' },
  'POST /api/certificates': { action: 'certificate_created', ref: 'bank_certificates', feature: 'investments' },
  'POST /api/certificates/:id/returns/:returnId/receive': { feature: 'investments' },
  'POST /api/associations': { action: 'association_created', ref: 'associations', feature: 'planning' },
  'POST /api/associations/:id/payments': { feature: 'planning' },
  // A schedule: XP once a month; the transactions it creates later earn nothing (not user actions).
  'POST /api/recurring-transactions': { action: 'recurring_created', feature: 'planning' },
  'PATCH /api/recurring-transactions/:id': { feature: 'planning' },
  'PUT /api/budgets/:id': { action: 'budget_set', feature: 'budget' },
  'PUT /api/income-plans/:year/:month': { action: 'income_plan_set', feature: 'planning' },
  'PUT /api/income-plans/:year': { action: 'income_plan_set', feature: 'planning' },
  // Reviewing: the budget screen and reports (the monthly report endpoint also feeds the dashboard, so it isn't counted).
  'GET /api/budgets': { feature: 'budget' },
  'GET /api/reports/annual': { action: 'report_reviewed', feature: 'report' },
  'GET /api/reports/monthly/export.csv': { action: 'report_reviewed', feature: 'report' },
  'GET /api/exports': { action: 'data_exported', feature: 'report' },
  'POST /api/imports': { action: 'import_completed', feature: 'transactions', when: (d) => Number(d.imported) > 0 },
  // Planning and reviewing (challenges count the days of each feature; no XP of their own).
  'GET /api/salary/plan': { feature: 'payday_review' },
  'PUT /api/salary/schedule': { feature: 'payday' },
  'POST /api/salary/deductions': { feature: 'payday' },
  'PUT /api/salary/deductions/:id': { feature: 'payday' },
  'POST /api/salary/deductions/:id/pay': { feature: 'payday' },
  'PUT /api/salary/payments/:date': { feature: 'payday' },
  'POST /api/salary/payments/:date/receive': { feature: 'payday' },
  'GET /api/recurring-transactions': { feature: 'recurring_review' },
  'GET /api/debts': { feature: 'debts_review' },
  'POST /api/gamification/reviews/monthly': { feature: 'monthly_review' },
  'PUT /api/gamification/goals': { feature: 'planning' },
  // Credit cards: a card is a wallet and a purchase is an expense — the same rules, keys and caps (0066), so a
  // record is never counted twice. A repayment is settling (the transfer behind it earns nothing).
  'POST /api/credit-cards': { action: 'wallet_created', ref: 'wallets', refId: 'walletId', feature: 'accounts' },
  'POST /api/credit-cards/:id/purchases': { action: 'expense_created', ref: 'expense_transactions', refId: 'expenseId', feature: 'transactions' },
  'POST /api/credit-cards/:id/repayments': { feature: 'settlements' },
  'POST /api/credit-cards/:id/installments': { action: 'installment_plan_created', ref: 'credit_card_installment_plans', refId: 'plan.id', feature: 'planning' },
  // Paying or collecting against something already recorded is activity, not a new record — as with loan
  // repayments, association payments and certificate returns — so it earns no XP of its own (a payment or
  // receipt can be reversed and recorded again).
  'POST /api/credit-cards/installments/:id/pay': { feature: 'settlements' },
  'POST /api/credit-cards/installments/:id/settle': { feature: 'settlements' },
  'POST /api/credit-cards/installment-lines/:id/pay': { feature: 'settlements' },
  'POST /api/income-sources': { action: 'income_source_created', ref: 'income_sources', feature: 'organizing' },
  'POST /api/gold/sales': { action: 'gold_sale_recorded', ref: 'gold_transactions', feature: 'investments' },
  'POST /api/certificates/:id/redeem': { feature: 'investments' },
  'POST /api/associations/:id/payouts': { feature: 'planning' },
  'POST /api/associations/:id/turns/:turnId/collect': { feature: 'planning' },
  'POST /api/investments/clouds': { action: 'cloud_created', ref: 'investment_clouds', refId: 'cloudId', feature: 'planning' },
  'POST /api/investments/clouds/:id/transactions': { feature: 'planning' },
  // Zakat is calculated rarely: XP once a month, like setting a budget.
  'POST /api/zakat/calculations': { action: 'zakat_calculated', feature: 'planning' },
  'POST /api/zakat/payments': { feature: 'planning' },
  'POST /api/recurring-transactions/occurrences/:id/confirm': { feature: 'planning' },
  'POST /api/freelance/clients': { action: 'freelance_client_created', ref: 'freelance_clients', feature: 'organizing' },
  'POST /api/freelance/projects': { action: 'freelance_project_created', ref: 'freelance_projects', feature: 'planning' },
  'POST /api/freelance/projects/:id/obligations': { feature: 'planning' },
  'POST /api/freelance/projects/:id/receipts': { feature: 'transactions' },
};

/** The gamification event for a finished request, or null. */
export function gamificationEventFor(method: string, routeUrl: string | undefined, status: number, payload: unknown): GamificationEvent | null {
  if (!routeUrl || status >= 400) return null;
  const rule = RULES[`${method} ${routeUrl}`];
  if (!rule) return null;
  let data: Record<string, unknown> = {};
  if (rule.ref || rule.when) {
    if (typeof payload !== 'string') return { feature: rule.feature };
    try {
      data = (JSON.parse(payload) as { data?: Record<string, unknown> }).data ?? {};
    } catch {
      return { feature: rule.feature };
    }
  }
  if (rule.when && !rule.when(data)) return { feature: rule.feature };
  if (rule.ref) {
    const id = (rule.refId ?? 'id').split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), data);
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) return { feature: rule.feature };
    return { action: rule.action, refType: rule.ref, refId: String(id), feature: rule.feature };
  }
  return { action: rule.action, feature: rule.feature };
}
