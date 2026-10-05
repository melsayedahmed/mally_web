import { ExpenseSummaryPanel } from '../features/transactions/SummaryPanels';
import { TransactionsTable } from '../features/transactions/TransactionsTable';

/** Expenses for the selected month: summary, daily chart, top 5, category budgets and the full record list. */
export function ExpensesPage() {
  return (
    <div className="flex flex-col gap-8">
      <ExpenseSummaryPanel />
      <TransactionsTable kind="expense" />
    </div>
  );
}
