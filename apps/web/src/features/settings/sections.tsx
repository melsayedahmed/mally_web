import {
  CATEGORY_KIND_LABELS,
  type ExpenseCategoryListItem,
  INCOME_SOURCE_TYPE_LABELS,
  type IncomeSourceListItem,
  Money,
  WALLET_TYPE_LABELS,
  type WalletListItem,
} from '@pfm/shared';
import { Banknote, Tags, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, MoneyText } from '../../components/ui/Card';
import type { Column } from '../../components/ui/DataTable';
import { CurrencyAmounts, CurrencyTag, totalsByCurrency } from '../currency/ui';
import { cardDebtTotals, walletTotals } from '../wallets/cards';
import { CategoryFormModal } from './CategoryFormModal';
import { IncomeSourceFormModal } from './IncomeSourceFormModal';
import { MasterSection } from './MasterSection';
import { WalletFormModal } from './WalletFormModal';
import { SystemBadge, UsageText } from './components';
import { t as tl } from '@pfm/shared';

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
  header: tl('العمليات'),
  align: 'center',
  hideOnMobile: true,
  sortValue: (r) => r.usageCount,
  render: (r) => <UsageText count={r.usageCount} />,
});

// ======================================================================= categories

export function CategoriesSection() {
  const columns: Column<ExpenseCategoryListItem>[] = [
    { key: 'name', header: tl('التصنيف'), sortValue: (c) => c.name, render: (c) => <NameCell name={c.name} color={c.color} isSystem={c.isSystem} /> },
    {
      key: 'budget',
      header: tl('الميزانية الشهرية'),
      align: 'end',
      compare: (a, b) => compareNullableMoney(a.monthlyBudget, b.monthlyBudget),
      render: (c) => (c.monthlyBudget === null ? <span className="text-xs text-slate-400">{tl('بدون ميزانية')}</span> : <MoneyText value={c.monthlyBudget} className="font-medium" />),
    },
    { key: 'kind', header: tl('النوع'), hideOnMobile: true, sortValue: (c) => CATEGORY_KIND_LABELS[c.kind], render: (c) => CATEGORY_KIND_LABELS[c.kind] },
    usageColumn(),
  ];

  return (
    <MasterSection
      resource="categories"
      title={tl('تصنيفات المصروفات')}
      description={tl('لكل تصنيف ميزانية شهرية اختيارية. تعديل الميزانية ينعكس فوراً على حسابات الميزانية ولوحة التحكم.')}
      noun={tl('التصنيف')}
      addLabel={tl('إضافة تصنيف')}
      emptyIcon={<Tags className="size-7" />}
      emptyDescription={tl('أضف تصنيفات مثل بنزين، أكل، قهوة لتنظيم مصروفاتك.')}
      columns={columns}
      searchText={(c) => `${c.name} ${CATEGORY_KIND_LABELS[c.kind]}`}
      renderForm={(row, onClose) => <CategoryFormModal category={row} onClose={onClose} />}
      summary={(rows) => {
        const active = rows.filter((r) => r.status === 'active');
        const budgeted = active.filter((r) => r.monthlyBudget !== null);
        return (
          <SummaryTiles
            tiles={[
              { label: tl('إجمالي الميزانية الشهرية'), value: <MoneyText value={Money.sum(budgeted.map((r) => r.monthlyBudget!))} />, hint: tl('للتصنيفات النشطة') },
              { label: tl('تصنيفات نشطة'), value: <span className="num">{active.length}</span> },
              { label: tl('بميزانية محددة'), value: <span className="num">{budgeted.length} / {active.length}</span> },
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
    {
      key: 'name',
      header: tl('المحفظة'),
      sortValue: (w) => w.name,
      render: (w) => (
        <span className="inline-flex items-center gap-1.5">
          <NameCell name={w.name} color={w.color} />
          <CurrencyTag currency={w.currency} />
        </span>
      ),
    },
    { key: 'type', header: tl('النوع'), hideOnMobile: true, sortValue: (w) => WALLET_TYPE_LABELS[w.type], render: (w) => WALLET_TYPE_LABELS[w.type] },
    {
      key: 'opening',
      header: tl('الرصيد الافتتاحي'),
      align: 'end',
      hideOnMobile: true,
      compare: (a, b) => Money.of(a.openingBalance).compare(b.openingBalance),
      render: (w) => (
        <div className="flex flex-col items-end">
          <MoneyText value={w.openingBalance} currency={w.currency} className="text-slate-600 dark:text-slate-300" />
          <span className="num text-[11px] text-slate-400">{w.openingDate}</span>
        </div>
      ),
    },
    {
      key: 'balance',
      header: tl('الرصيد الحالي'),
      align: 'end',
      compare: (a, b) => Money.of(a.balance.balance).compare(b.balance.balance),
      render: (w) => <MoneyText value={w.balance.balance} currency={w.currency} colored className="font-semibold" />,
    },
    usageColumn(),
  ];

  return (
    <MasterSection
      resource="wallets"
      title={tl('المحافظ')}
      description={tl('الرصيد الافتتاحي هو المبلغ المتاح في بداية فترة المتابعة، والرصيد الحالي يُحسب تلقائياً من العمليات. تغيير اسم المحفظة لا يغيّر أي عملية سابقة.')}
      noun={tl('المحفظة')}
      addLabel={tl('إضافة محفظة')}
      emptyIcon={<Wallet className="size-7" />}
      emptyDescription={tl('أضف محافظك مثل كاش، إنستاباي، فودافون كاش، فوري.')}
      columns={columns}
      searchText={(w) => `${w.name} ${WALLET_TYPE_LABELS[w.type]} ${w.notes ?? ''}`}
      renderForm={(row, onClose) => <WalletFormModal wallet={row} onClose={onClose} />}
      confirmWarning={(row, action) => {
        const w = row as unknown as WalletListItem;
        if (!w.balance || Money.of(w.balance.balance).isZero()) return null;
        // Same rule as the server (assertWalletArchivable): only empty wallets can be archived.
        return action === 'archive'
          ? tl('لا يمكن أرشفة محفظة رصيدها ليس صفراً؛ حوّل الرصيد إلى محفظة أخرى أولاً حتى يصبح صفراً.')
          : tl('تنبيه: رصيد هذه المحفظة الحالي ليس صفراً، وسيظل محسوباً ضمن أموالك.');
      }}
      summary={(rows) => {
        const live = rows.filter((r) => r.status !== 'archived');
        return (
          <SummaryTiles
            tiles={[
              // Per currency: wallets of different currencies are never added together.
              // Credit cards are owed, not owned: their debt has its own tile, never inside the wallets' total.
              {
                label: tl('إجمالي الأرصدة'),
                value: <CurrencyAmounts amounts={walletTotals(rows as unknown as WalletListItem[])} colored />,
                hint: tl('كل المحافظ بدون البطاقات الائتمانية (المؤرشفة رصيدها صفر)'),
              },
              ...(cardDebtTotals(rows as unknown as WalletListItem[]).length
                ? [{ label: tl('إجمالي مديونية البطاقات'), value: <CurrencyAmounts amounts={cardDebtTotals(rows as unknown as WalletListItem[])} />, hint: tl('المبلغ المستحق على البطاقات الائتمانية') }]
                : []),
              { label: tl('إجمالي الأرصدة الافتتاحية'), value: <CurrencyAmounts amounts={totalsByCurrency(live, (w) => w.currency, (w) => w.openingBalance)} /> },
              { label: tl('محافظ نشطة'), value: <span className="num">{rows.filter((r) => r.status === 'active').length}</span> },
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
    { key: 'name', header: tl('المصدر'), sortValue: (s) => s.name, render: (s) => <NameCell name={s.name} isSystem={s.isSystem} /> },
    { key: 'type', header: tl('النوع'), sortValue: (s) => INCOME_SOURCE_TYPE_LABELS[s.type], render: (s) => INCOME_SOURCE_TYPE_LABELS[s.type] },
    {
      key: 'expected',
      header: tl('المتوقع شهرياً'),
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
      title={tl('مصادر الدخل')}
      description={tl('تغيير اسم مصدر الدخل لا يؤثر على الدخل المسجل سابقاً — كل العمليات مرتبطة بالمصدر نفسه وليس باسمه.')}
      noun={tl('مصدر الدخل')}
      addLabel={tl('إضافة مصدر')}
      emptyIcon={<Banknote className="size-7" />}
      emptyDescription={tl('أضف مصادر دخلك مثل مرتب، فريلانس، من الأهل.')}
      columns={columns}
      searchText={(s) => `${s.name} ${INCOME_SOURCE_TYPE_LABELS[s.type]}`}
      renderForm={(row, onClose) => <IncomeSourceFormModal source={row} onClose={onClose} />}
    />
  );
}
