import { IncomeSummaryPanel } from '../features/transactions/SummaryPanels';
import { TransactionsTable } from '../features/transactions/TransactionsTable';

/** Income for the selected month: summary, daily chart, breakdowns and the full record list. */
export function IncomePage() {
  return (
    <div className="flex flex-col gap-8">
      <IncomeSummaryPanel />
      <TransactionsTable kind="income" />
    </div>
  );
}
