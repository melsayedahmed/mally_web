/**
 * Feature-usage analytics from the user's own API requests.
 *
 * Only the feature and the action are recorded (e.g. "gold / created"),
 * never amounts, names or any other value from the request. The mapping is
 * derived from the matched route, not from anything the client sends.
 * Page views are stored at most once per user, feature and day.
 */

export const FEATURES = [
  'dashboard',
  'income',
  'expenses',
  'transfers',
  'wallets',
  'gold',
  'certificates',
  'associations',
  'loans',
  'debts',
  'budget',
  'income_planning',
  'payday',
  'reports',
  'settings',
  'import_export',
  'progress',
] as const;
export type Feature = (typeof FEATURES)[number];

export type TrackedKind = 'created' | 'updated' | 'deleted' | 'viewed' | 'exported';

/** Route prefix → feature (first match wins; more specific first). */
const ROUTE_FEATURES: [prefix: string, feature: Feature][] = [
  ['/api/dashboard', 'dashboard'],
  ['/api/ledger', 'dashboard'],
  ['/api/income-plans', 'income_planning'],
  ['/api/income-sources', 'settings'],
  ['/api/income', 'income'],
  ['/api/expenses', 'expenses'],
  ['/api/transfers', 'transfers'],
  ['/api/wallets', 'wallets'],
  ['/api/gold', 'gold'],
  ['/api/certificates', 'certificates'],
  ['/api/associations', 'associations'],
  ['/api/loans', 'loans'],
  ['/api/debts', 'debts'],
  ['/api/budgets', 'budget'],
  ['/api/payday', 'payday'],
  ['/api/reports', 'reports'],
  ['/api/categories', 'settings'],
  ['/api/settings', 'settings'],
  ['/api/exchange-rates', 'settings'],
  ['/api/currencies', 'settings'],
  ['/api/imports', 'import_export'],
  ['/api/exports', 'import_export'],
  ['/api/gamification', 'progress'],
];

/** Read-only helpers the screens call alongside their main list; not a "use" of a feature. */
const NOT_A_VIEW = ['/api/gamification', '/api/imports/templates/:dataset', '/api/imports/:id/error-report', '/api/imports/:id', '/api/settings/statuses', '/api/currencies', '/api/income/summary', '/api/expenses/summary', '/api/loans/summary', '/api/debts/summary'];

export function activityFor(method: string, routeUrl: string | undefined, status: number): { kind: TrackedKind; feature: Feature } | null {
  if (!routeUrl || status >= 400) return null;
  const feature = ROUTE_FEATURES.find(([prefix]) => routeUrl === prefix || routeUrl.startsWith(`${prefix}/`) || routeUrl.startsWith(`${prefix}?`))?.[1];
  if (!feature) return null;
  switch (method) {
    case 'POST':
      return { kind: 'created', feature };
    case 'PUT':
    case 'PATCH':
      return { kind: 'updated', feature };
    case 'DELETE':
      return { kind: 'deleted', feature };
    case 'GET':
      if (routeUrl.endsWith('.csv') || routeUrl === '/api/exports') return { kind: 'exported', feature };
      if (NOT_A_VIEW.includes(routeUrl)) return null;
      return { kind: 'viewed', feature };
    default:
      return null;
  }
}
