import {
  CATEGORY_KIND_LABELS,
  type ExpenseCategoryListItem,
  INCOME_SOURCE_TYPE_LABELS,
  type IncomeSourceListItem,
  Money,
  WALLET_TYPE_LABELS,
  type WalletListItem,
  totalWalletsBalance,
} from '@pfm/shared';
import { Banknote, Tags, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, MoneyText } from '../../components/ui/Card';
import type { Column } from '../../components/ui/DataTable';
import { CategoryFormModal } from './CategoryFormModal';
import { IncomeSourceFormModal } from './IncomeSourceFormModal';
import { MasterSection } from './MasterSection';
import { WalletFormModal } from './WalletFormModal';
import { SystemBadge, UsageText } from './components';

/** Compare nullable money values; nulls sort first. */
const compareNullableMoney = (a: string | null, b: string | null) =>
  a === null ? (b === null ? 0 : -1) : b === null ? 1 : Money.of(a).compare(b);

function NameCell({ name, color, isSystem }: { name: string; color?: string; isSystem?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      {color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />}
      <span className="font-medium text-slate-800 dark:text-slate-100">{name}</span>
      {isSystem && <SystemBadge />}
    </div>
  );
}

function SummaryTiles({ tiles }: { tiles: { label: string; value: ReactNode; hint?: string }[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {tiles.map((t) => (
        <Card key={t.label} className="px-4 py-3">
          <p className="text-xs text-slate-500">{t.label}</p>
          <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{t.value}</div>
          {t.hint && <p className="mt-0.5 text-[11px] text-slate-400">{t.hint}</p>}
        </Card>
      ))}
    </div>
  );
}

const usageColumn = <T extends { usageCount: number }>(): Column<T> => ({
  key: 'usage',
  header: 'العمليات',
  align: 'center',
  hideOnMobile: true,
  sortValue: (r) => r.usageCount,
  render: (r) => <UsageText count={r.usageCount} />,
});

// ======================================================================= categories

export function CategoriesSection() {
  const columns: Column<ExpenseCategoryListItem>[] = [
    { key: 'name', header: 'التصنيف', sortValue: (c) => c.name, render: (c) => <NameCell name={c.name} color={c.color} isSystem={c.isSystem} /> },
    {
      key: 'budget',
      header: 'الميزانية الشهرية',
      align: 'end',
      compare: (a, b) => compareNullableMoney(a.monthlyBudget, b.monthlyBudget),
      render: (c) => (c.monthlyBudget === null ? <span className="text-xs text-slate-400">بدون ميزانية</span> : <MoneyText value={c.monthlyBudget} className="font-medium" />),
    },
    { key: 'kind', header: 'النوع', hideOnMobile: true, sortValue: (c) => CATEGORY_KIND_LABELS[c.kind], render: (c) => CATEGORY_KIND_LABELS[c.kind] },
    usageColumn(),
  ];

  return (
    <MasterSection
      resource="categories"
      title="تصنيفات المصروفات"
      description="لكل تصنيف ميزانية شهرية اختيارية. تعديل الميزانية ينعكس فوراً على حسابات الميزانية ولوحة التحكم."
      noun="التصنيف"
      addLabel="إضافة تصنيف"
      emptyIcon={<Tags className="size-7" />}
      emptyDescription="أضف تصنيفات مثل بنزين، أكل، قهوة لتنظيم مصروفاتك."
      columns={columns}
      searchText={(c) => `${c.name} ${CATEGORY_KIND_LABELS[c.kind]}`}
      renderForm={(row, onClose) => <CategoryFormModal category={row} onClose={onClose} />}
      summary={(rows) => {
        const active = rows.filter((r) => r.status === 'active');
        const budgeted = active.filter((r) => r.monthlyBudget !== null);
        return (
          <SummaryTiles
            tiles={[
              { label: 'إجمالي الميزانية الشهرية', value: <MoneyText value={Money.sum(budgeted.map((r) => r.monthlyBudget!))} />, hint: 'للتصنيفات النشطة' },
              { label: 'تصنيفات نشطة', value: <span className="num">{active.length}</span> },
              { label: 'بميزانية محددة', value: <span className="num">{budgeted.length} / {active.length}</span> },
            ]}
          />
        );
      }}
    />
  );
}

// ======================================================================= wallets

export function WalletsSection() {
  const columns: Column<WalletListItem>[] = [
    { key: 'name', header: 'المحفظة', sortValue: (w) => w.name, render: (w) => <NameCell name={w.name} color={w.color} /> },
    { key: 'type', header: 'النوع', hideOnMobile: true, sortValue: (w) => WALLET_TYPE_LABELS[w.type], render: (w) => WALLET_TYPE_LABELS[w.type] },
    {
      key: 'opening',
      header: 'الرصيد الافتتاحي',
      align: 'end',
      hideOnMobile: true,
      compare: (a, b) => Money.of(a.openingBalance).compare(b.openingBalance),
      render: (w) => (
        <div className="flex flex-col items-end">
          <MoneyText value={w.openingBalance} className="text-slate-600 dark:text-slate-300" />
          <span className="num text-[11px] text-slate-400">{w.openingDate}</span>
        </div>
      ),
    },
    {
      key: 'balance',
      header: 'الرصيد الحالي',
      align: 'end',
      compare: (a, b) => Money.of(a.balance.balance).compare(b.balance.balance),
      render: (w) => <MoneyText value={w.balance.balance} colored className="font-semibold" />,
    },
    usageColumn(),
  ];

  return (
    <MasterSection
      resource="wallets"
      title="المحافظ"
      description="الرصيد الافتتاحي هو المبلغ المتاح في بداية فترة المتابعة، والرصيد الحالي يُحسب تلقائياً من العمليات. تغيير اسم المحفظة لا يغيّر أي عملية سابقة."
      noun="المحفظة"
      addLabel="إضافة محفظة"
      emptyIcon={<Wallet className="size-7" />}
      emptyDescription="أضف محافظك مثل كاش، إنستاباي، فودافون كاش، فوري."
      columns={columns}
      searchText={(w) => `${w.name} ${WALLET_TYPE_LABELS[w.type]} ${w.notes ?? ''}`}
      renderForm={(row, onClose) => <WalletFormModal wallet={row} onClose={onClose} />}
      confirmWarning={(row, action) => {
        const w = row as unknown as WalletListItem;
        if (!w.balance || Money.of(w.balance.balance).isZero()) return null;
        // Same rule as the server (assertWalletArchivable): only empty wallets can be archived.
        return action === 'archive'
          ? 'لا يمكن أرشفة محفظة رصيدها ليس صفراً؛ حوّل الرصيد إلى محفظة أخرى أولاً حتى يصبح صفراً.'
          : 'تنبيه: رصيد هذه المحفظة الحالي ليس صفراً، وسيظل محسوباً ضمن أموالك.';
      }}
      summary={(rows) => {
        const live = rows.filter((r) => r.status !== 'archived');
        return (
          <SummaryTiles
            tiles={[
              { label: 'إجمالي الأرصدة', value: <MoneyText value={totalWalletsBalance(rows as unknown as WalletListItem[])} colored />, hint: 'كل المحافظ (المؤرشفة رصيدها صفر)' },
              { label: 'إجمالي الأرصدة الافتتاحية', value: <MoneyText value={Money.sum(live.map((w) => w.openingBalance))} /> },
              { label: 'محافظ نشطة', value: <span className="num">{rows.filter((r) => r.status === 'active').length}</span> },
            ]}
          />
        );
      }}
    />
  );
}

// ======================================================================= income sources

export function IncomeSourcesSection() {
  const columns: Column<IncomeSourceListItem>[] = [
    { key: 'name', header: 'المصدر', sortValue: (s) => s.name, render: (s) => <NameCell name={s.name} isSystem={s.isSystem} /> },
    { key: 'type', header: 'النوع', sortValue: (s) => INCOME_SOURCE_TYPE_LABELS[s.type], render: (s) => INCOME_SOURCE_TYPE_LABELS[s.type] },
    {
      key: 'expected',
      header: 'المتوقع شهرياً',
      align: 'end',
      hideOnMobile: true,
      compare: (a, b) => compareNullableMoney(a.expectedMonthlyAmount, b.expectedMonthlyAmount),
      render: (s) => (s.expectedMonthlyAmount === null ? <span className="text-xs text-slate-400">—</span> : <MoneyText value={s.expectedMonthlyAmount} />),
    },
    usageColumn(),
  ];

  return (
    <MasterSection
      resource="income-sources"
      title="مصادر الدخل"
      description="تغيير اسم مصدر الدخل لا يؤثر على الدخل المسجل سابقاً — كل العمليات مرتبطة بالمصدر نفسه وليس باسمه."
      noun="مصدر الدخل"
      addLabel="إضافة مصدر"
      emptyIcon={<Banknote className="size-7" />}
      emptyDescription="أضف مصادر دخلك مثل مرتب، فريلانس، من الأهل."
      columns={columns}
      searchText={(s) => `${s.name} ${INCOME_SOURCE_TYPE_LABELS[s.type]}`}
      renderForm={(row, onClose) => <IncomeSourceFormModal source={row} onClose={onClose} />}
    />
  );
}
