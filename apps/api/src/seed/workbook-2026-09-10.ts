/**
 * Historical data from the original workbook (متابعة الدخل والمصروفات) for
 * September and October 2026 — transcribed row by row, amounts in EGP.
 * `row` is the workbook row number, kept for traceability.
 *
 * How workbook rows map to the application's accounting rules:
 * - The workbook books money lent and debts repaid as expenses under «سلف».
 *   Where the loans/debts sheets hold the matching record, those rows are
 *   imported as the loan / debt repayment instead (same date, wallet, amount),
 *   so they move money and settle the record without counting as consumption:
 *     row 41 (25, سلفة لعمر)            → loan to عمر
 *     row 63 (270, عبد الناصر 200+70)   → repayments of both عبد الناصر debts
 *     row 74 (1,200, سداد سلفة بابا)    → repayment of the بابا debt
 *   Row 9 (2,000, سداد دين لمحمود) has no matching debt record, so it stays an
 *   expense exactly as in the workbook (decision confirmed by the owner).
 * - Opening balances are the balances at the start of September (they include
 *   the leftover of the previous month), dated 2026-09-01. InstaPay opens on
 *   2026-08-01 with 1,000 so that the August loan to كرانشي (from InstaPay)
 *   can be recorded and InstaPay still holds the workbook's 0 on 1 September.
 * - Fawry starts at −14, which the app allows only for card-type wallets, so
 *   Fawry is a "card" wallet (owner's decision; no rule was changed).
 */

export interface WorkbookWallet {
  name: string;
  /** Seeded Arabic name of the same wallet, renamed on import. */
  legacyName: string;
  type: 'cash' | 'e_wallet' | 'card';
  openingBalance: string;
  openingDate: string;
}

export const WALLETS: WorkbookWallet[] = [
  { name: 'Cash', legacyName: 'كاش', type: 'cash', openingBalance: '655', openingDate: '2026-09-01' },
  { name: 'InstaPay', legacyName: 'إنستاباي', type: 'e_wallet', openingBalance: '1000', openingDate: '2026-08-01' },
  { name: 'Vodafone Cash', legacyName: 'فودافون كاش', type: 'e_wallet', openingBalance: '50', openingDate: '2026-09-01' },
  { name: 'Fawry', legacyName: 'فوري', type: 'card', openingBalance: '-14', openingDate: '2026-09-01' },
];

/** الإعدادات: categories with their monthly budget. */
export const CATEGORIES: { name: string; budget: string; kind: 'essential' | 'lifestyle' | 'obligation' | 'other' }[] = [
  { name: 'بنزين', budget: '1200', kind: 'essential' },
  { name: 'جمعيات', budget: '6000', kind: 'obligation' },
  { name: 'أكل', budget: '3000', kind: 'essential' },
  { name: 'شرب', budget: '500', kind: 'essential' },
  { name: 'قهوة', budget: '600', kind: 'lifestyle' },
  { name: 'داتا ورصيد', budget: '500', kind: 'essential' },
  { name: 'ثاندر (معاش)', budget: '250', kind: 'obligation' },
  { name: 'ثاندر', budget: '1000', kind: 'obligation' },
  { name: 'خروجات', budget: '2000', kind: 'lifestyle' },
  { name: 'سلف', budget: '0', kind: 'obligation' },
  { name: 'مستلزمات الموتوسكيل', budget: '0', kind: 'essential' },
  { name: 'غيار زيت', budget: '650', kind: 'essential' },
  { name: 'طوارئ', budget: '0', kind: 'other' },
];

/** الإعدادات: income sources. */
export const INCOME_SOURCES: { name: string; type: 'salary' | 'freelance' | 'family' | 'investment' | 'other' }[] = [
  { name: 'مرتب', type: 'salary' },
  { name: 'فريلانس', type: 'freelance' },
  { name: 'من الأهل', type: 'family' },
  { name: 'أخرى', type: 'other' },
  { name: 'أرباح شهادات', type: 'investment' },
  { name: 'عائد شهادات', type: 'investment' },
];

export interface IncomeRow { row: number; date: string; amount: string; wallet: string; source: string; notes: string | null }
export interface ExpenseRow { row: number; date: string; amount: string; category: string; wallet: string; notes: string | null }
export interface TransferRow { row: number; date: string; from: string; to: string; amount: string; notes: string | null }

const inc = (row: number, date: string, amount: string, wallet: string, source: string, notes: string | null = null): IncomeRow => ({ row, date, amount, wallet, source, notes });
const exp = (row: number, date: string, amount: string, category: string, wallet: string, notes: string | null = null): ExpenseRow => ({ row, date, amount, category, wallet, notes });
const tr = (row: number, date: string, from: string, to: string, amount: string, notes: string | null = null): TransferRow => ({ row, date, from, to, amount, notes });

/** الدخل */
export const INCOME: IncomeRow[] = [
  inc(4, '2026-09-01', '8500', 'Fawry', 'مرتب', 'قبض اليوم'),
  inc(5, '2026-09-01', '2500', 'InstaPay', 'من الأهل', 'من بابا'),
  inc(6, '2026-09-06', '1000', 'InstaPay', 'فريلانس', 'فريلانس'),
  inc(8, '2026-09-14', '1580', 'InstaPay', 'أرباح شهادات'),
  inc(9, '2026-09-16', '8940', 'Fawry', 'مرتب', 'قبض النص التاني'),
  inc(10, '2026-09-17', '200', 'InstaPay', 'فريلانس'),
  inc(11, '2026-09-27', '1450', 'InstaPay', 'فريلانس'),
  inc(12, '2026-09-30', '300', 'InstaPay', 'فريلانس'),
  inc(13, '2026-09-30', '650', 'InstaPay', 'فريلانس'),
  inc(14, '2026-10-01', '8700', 'Fawry', 'مرتب'),
  inc(15, '2026-10-01', '250', 'Fawry', 'فريلانس'),
];

/** المصروفات — every row of the sheet, including the «سلف» rows mapped below. */
export const EXPENSE_SHEET: ExpenseRow[] = [
  exp(4, '2026-09-01', '200', 'أكل', 'Cash'),
  exp(5, '2026-09-01', '20', 'شرب', 'Cash'),
  exp(6, '2026-09-01', '3000', 'جمعيات', 'InstaPay', 'قسط جمعية 1'),
  exp(7, '2026-09-01', '2000', 'جمعيات', 'InstaPay', 'قسط جمعية 2'),
  exp(8, '2026-09-01', '1000', 'جمعيات', 'InstaPay', 'قسط جمعية 3'),
  exp(9, '2026-09-01', '2000', 'سلف', 'InstaPay', 'سداد دين لمحمود (مش سلفة جديدة)'),
  exp(10, '2026-09-01', '80', 'مستلزمات الموتوسكيل', 'Cash', 'بلف كاوتش (2)'),
  exp(11, '2026-09-01', '50', 'مستلزمات الموتوسكيل', 'Cash', 'الفك والتركيب'),
  exp(12, '2026-09-01', '300', 'مستلزمات الموتوسكيل', 'Cash', 'لحام'),
  exp(13, '2026-09-01', '20', 'مستلزمات الموتوسكيل', 'Cash', 'أمير'),
  exp(14, '2026-09-02', '50', 'أكل', 'Cash'),
  exp(15, '2026-09-02', '100', 'طوارئ', 'Cash', 'تصليح موبايل'),
  exp(16, '2026-09-02', '50', 'أكل', 'Cash'),
  exp(17, '2026-09-02', '25', 'شرب', 'Cash'),
  exp(18, '2026-09-03', '65', 'أكل', 'Cash'),
  exp(19, '2026-09-03', '40', 'شرب', 'Cash'),
  exp(20, '2026-09-03', '30', 'قهوة', 'Cash'),
  exp(21, '2026-09-03', '20', 'شرب', 'Cash'),
  exp(22, '2026-09-03', '370', 'خروجات', 'Cash', 'شماريخ'),
  exp(23, '2026-09-04', '20', 'مستلزمات الموتوسكيل', 'Cash', 'نفخ الكاوتش'),
  exp(24, '2026-09-04', '20', 'شرب', 'Cash'),
  exp(25, '2026-09-04', '10', 'أكل', 'Cash'),
  exp(26, '2026-09-04', '20', 'خروجات', 'Cash', 'لعب كورة'),
  exp(27, '2026-09-05', '65', 'أكل', 'Cash'),
  exp(28, '2026-09-05', '20', 'شرب', 'Cash'),
  exp(29, '2026-09-05', '200', 'بنزين', 'Cash'),
  exp(30, '2026-09-05', '70', 'أكل', 'Cash'),
  exp(31, '2026-09-06', '65', 'أكل', 'Cash'),
  exp(32, '2026-09-06', '40', 'شرب', 'Cash'),
  exp(33, '2026-09-06', '5', 'خروجات', 'Fawry', 'مصاريف متنوعة (مش فاكر)'),
  exp(34, '2026-09-06', '165', 'خروجات', 'Cash', 'مصاريف متنوعة (مش فاكر)'),
  exp(35, '2026-09-06', '15', 'قهوة', 'Cash'),
  exp(36, '2026-09-06', '75', 'داتا ورصيد', 'InstaPay'),
  exp(37, '2026-09-07', '20', 'أكل', 'Cash'),
  exp(38, '2026-09-07', '20', 'شرب', 'Cash'),
  exp(39, '2026-09-07', '1800', 'مستلزمات الموتوسكيل', 'InstaPay', 'فردة كاوتش خلفي'),
  exp(40, '2026-09-07', '110', 'أكل', 'Cash'),
  exp(41, '2026-09-07', '25', 'سلف', 'Cash', 'سلفة لعمر'),
  exp(42, '2026-09-08', '65', 'قهوة', 'Cash'),
  exp(43, '2026-09-08', '200', 'مستلزمات الموتوسكيل', 'Cash', 'تغيير الكاوتش'),
  exp(44, '2026-09-08', '65', 'أكل', 'Cash'),
  exp(45, '2026-09-08', '600', 'غيار زيت', 'Cash', 'تغيير زيت'),
  exp(46, '2026-09-09', '50', 'أكل', 'Cash'),
  exp(47, '2026-09-10', '40', 'شرب', 'Cash'),
  exp(48, '2026-09-10', '30', 'أكل', 'Cash'),
  exp(49, '2026-09-10', '45', 'أكل', 'Cash'),
  exp(50, '2026-09-10', '15', 'شرب', 'Cash'),
  exp(51, '2026-09-10', '30', 'قهوة', 'Cash'),
  exp(52, '2026-09-11', '20', 'شرب', 'Cash'),
  exp(53, '2026-09-12', '150', 'بنزين', 'Fawry'),
  exp(54, '2026-09-12', '50', 'أكل', 'Cash'),
  exp(55, '2026-09-12', '20', 'شرب', 'Cash'),
  exp(56, '2026-09-12', '70', 'داتا ورصيد', 'InstaPay', 'من سلفة عبد الناصر'),
  exp(57, '2026-09-12', '85', 'أكل', 'InstaPay'),
  exp(58, '2026-09-13', '40', 'قهوة', 'Cash'),
  exp(59, '2026-09-13', '15', 'أكل', 'Cash'),
  exp(60, '2026-09-14', '170', 'أكل', 'Cash'),
  exp(61, '2026-09-14', '30', 'أكل', 'InstaPay'),
  exp(62, '2026-09-14', '20', 'شرب', 'InstaPay'),
  exp(63, '2026-09-14', '270', 'سلف', 'InstaPay', 'سداد دين لأحمد عبد الناصر (200+70)'),
  exp(64, '2026-09-15', '130', 'أكل', 'InstaPay'),
  exp(65, '2026-09-15', '20', 'شرب', 'Cash'),
  exp(66, '2026-09-15', '200', 'أكل', 'InstaPay'),
  exp(67, '2026-09-16', '4000', 'مستلزمات الموتوسكيل', 'Fawry', 'باقي فلوس تصليح الموتوسيكل لعتمان'),
  exp(68, '2026-09-16', '260', 'بنزين', 'InstaPay'),
  exp(69, '2026-09-16', '950', 'ثاندر', 'InstaPay'),
  exp(70, '2026-09-16', '50', 'ثاندر', 'Vodafone Cash'),
  exp(71, '2026-09-16', '20', 'شرب', 'Cash'),
  exp(72, '2026-09-16', '30', 'أكل', 'Cash'),
  exp(73, '2026-09-16', '50', 'داتا ورصيد', 'InstaPay', 'رصيد'),
  exp(74, '2026-09-16', '1200', 'سلف', 'InstaPay', 'سداد سلفة بابا'),
  exp(75, '2026-09-16', '50', 'أكل', 'Cash'),
  exp(76, '2026-09-17', '540', 'خروجات', 'InstaPay'),
  exp(77, '2026-09-17', '136', 'أكل', 'InstaPay', 'مستلزمات بيت'),
  exp(78, '2026-09-17', '125', 'أكل', 'InstaPay', 'لب'),
  exp(79, '2026-09-17', '100', 'أكل', 'InstaPay'),
  exp(80, '2026-09-17', '50', 'قهوة', 'Cash'),
  exp(81, '2026-09-18', '45', 'أكل', 'InstaPay'),
  exp(82, '2026-09-18', '10', 'أكل', 'Cash'),
  exp(83, '2026-09-19', '50', 'أكل', 'Cash'),
  exp(84, '2026-09-19', '40', 'أكل', 'Cash'),
  exp(85, '2026-09-19', '50', 'أكل', 'Cash'),
  exp(86, '2026-09-20', '303', 'خروجات', 'InstaPay'),
  exp(87, '2026-09-20', '275', 'خروجات', 'InstaPay'),
  exp(88, '2026-09-20', '40', 'قهوة', 'Cash'),
  exp(89, '2026-09-20', '70', 'داتا ورصيد', 'InstaPay', 'رصيد'),
  exp(90, '2026-09-17', '410', 'خروجات', 'Cash'),
  exp(91, '2026-09-21', '20', 'شرب', 'Cash'),
  exp(92, '2026-09-21', '20', 'أكل', 'Cash'),
  exp(93, '2026-09-21', '25', 'أكل', 'Cash'),
  exp(94, '2026-09-22', '60', 'أكل', 'Cash'),
  exp(95, '2026-09-22', '20', 'شرب', 'Cash'),
  exp(96, '2026-09-22', '85', 'أكل', 'Cash'),
  exp(97, '2026-09-23', '120', 'قهوة', 'Cash'),
  exp(98, '2026-09-23', '105', 'أكل', 'Cash'),
  exp(99, '2026-09-23', '45', 'شرب', 'Cash'),
  exp(101, '2026-09-24', '100', 'أكل', 'Cash'),
  exp(102, '2026-09-24', '35', 'أكل', 'Cash'),
  exp(103, '2026-09-24', '70', 'قهوة', 'InstaPay'),
  exp(104, '2026-09-24', '20', 'أكل', 'Cash'),
  exp(105, '2026-09-25', '200', 'داتا ورصيد', 'InstaPay', 'رصيد'),
  exp(106, '2026-09-25', '65', 'أكل', 'InstaPay'),
  exp(107, '2026-09-25', '20', 'شرب', 'InstaPay'),
  exp(108, '2026-09-26', '180', 'بنزين', 'InstaPay'),
  exp(109, '2026-09-26', '900', 'خروجات', 'InstaPay'),
  exp(110, '2026-09-28', '185', 'بنزين', 'InstaPay'),
  exp(111, '2026-09-29', '100', 'أكل', 'InstaPay'),
  exp(112, '2026-09-29', '70', 'قهوة', 'InstaPay'),
  exp(113, '2026-09-30', '55', 'أكل', 'InstaPay'),
  exp(114, '2026-09-30', '55', 'مستلزمات الموتوسكيل', 'InstaPay'),
  exp(115, '2026-09-30', '40', 'شرب', 'InstaPay'),
  exp(116, '2026-09-30', '115', 'أكل', 'InstaPay'),
  exp(117, '2026-09-30', '80', 'داتا ورصيد', 'InstaPay', 'رصيد'),
  exp(118, '2026-10-01', '650', 'غيار زيت', 'InstaPay'),
  exp(119, '2026-10-01', '6000', 'جمعيات', 'InstaPay'),
  exp(120, '2026-10-01', '250', 'ثاندر (معاش)', 'InstaPay'),
  exp(121, '2026-10-01', '165', 'بنزين', 'InstaPay'),
  exp(122, '2026-10-01', '70', 'أكل', 'Cash'),
  exp(123, '2026-10-01', '90', 'شرب', 'Cash'),
  exp(124, '2026-10-01', '80', 'قهوة', 'Cash'),
  exp(125, '2026-10-02', '20', 'أكل', 'Cash'),
  exp(126, '2026-10-02', '20', 'شرب', 'Cash'),
  exp(127, '2026-10-02', '70', 'قهوة', 'Cash'),
  exp(128, '2026-10-03', '960', 'خروجات', 'InstaPay'),
  exp(129, '2026-10-03', '100', 'داتا ورصيد', 'Fawry', 'رصيد'),
  exp(130, '2026-10-04', '220', 'أكل', 'InstaPay'),
  exp(131, '2026-10-03', '50', 'شرب', 'Cash'),
  exp(132, '2026-10-04', '20', 'أكل', 'Cash'),
  exp(133, '2026-10-04', '10', 'أكل', 'InstaPay'),
  exp(134, '2026-10-05', '590', 'أكل', 'InstaPay'),
  exp(135, '2026-10-05', '40', 'شرب', 'InstaPay'),
];

/** Expense-sheet rows that the loans / debts sheets record as a loan or a debt repayment. */
export const SETTLEMENT_ROWS = [41, 63, 74] as const;

/** Rows imported as expenses (everything except the settlement rows). */
export const EXPENSES: ExpenseRow[] = EXPENSE_SHEET.filter((e) => !(SETTLEMENT_ROWS as readonly number[]).includes(e.row));

/** التحويلات */
export const TRANSFERS: TransferRow[] = [
  tr(4, '2026-09-01', 'Fawry', 'InstaPay', '8000', 'تحويل من فوري'),
  tr(5, '2026-09-01', 'Fawry', 'Cash', '475', 'سحب الباقي كاش من فوري'),
  tr(6, '2026-09-01', 'Cash', 'InstaPay', '200'),
  tr(7, '2026-09-01', 'InstaPay', 'Cash', '200', 'سحب كاش'),
  tr(8, '2026-09-01', 'InstaPay', 'Cash', '2500', 'سحب كل الفلوس من انستاباي'),
  tr(9, '2026-09-06', 'Cash', 'Fawry', '100'),
  tr(10, '2026-09-07', 'Cash', 'InstaPay', '800'),
  tr(11, '2026-09-07', 'Cash', 'InstaPay', '200'),
  tr(12, '2026-09-07', 'Cash', 'Fawry', '100'),
  tr(13, '2026-09-07', 'InstaPay', 'Cash', '50'),
  tr(14, '2026-09-10', 'Cash', 'InstaPay', '100'),
  tr(15, '2026-09-13', 'Cash', 'InstaPay', '45'),
  tr(16, '2026-09-14', 'InstaPay', 'Cash', '50'),
  tr(17, '2026-09-15', 'Fawry', 'InstaPay', '50'),
  tr(18, '2026-09-16', 'Fawry', 'InstaPay', '4000'),
  tr(19, '2026-09-16', 'Fawry', 'Cash', '1000'),
  tr(20, '2026-09-17', 'InstaPay', 'Cash', '20'),
  tr(21, '2026-09-17', 'Cash', 'InstaPay', '50'),
  tr(22, '2026-09-20', 'InstaPay', 'Fawry', '55', 'تسوية رصيد فوري ليبقى 1 جنيه'),
  tr(23, '2026-09-17', 'InstaPay', 'Cash', '150'),
  tr(24, '2026-09-22', 'InstaPay', 'Cash', '300'),
  tr(25, '2026-09-30', 'Cash', 'InstaPay', '45'),
  tr(26, '2026-10-01', 'Fawry', 'Cash', '1000'),
  tr(27, '2026-10-01', 'Fawry', 'InstaPay', '7700'),
  tr(28, '2026-10-05', 'Cash', 'InstaPay', '150'),
];

interface Repayment { date: string; amount: string; wallet: string; notes: string | null }
export interface SettlementRecord { person: string; date: string; wallet: string; principal: string; notes: string | null; repayments: Repayment[] }

/** السلف (loans given). عمر's loan is expense-sheet row 41; it was returned the same day to Cash. */
export const LOANS: SettlementRecord[] = [
  { person: 'عمر', date: '2026-09-07', wallet: 'Cash', principal: '25', notes: 'سلفة لعمر', repayments: [{ date: '2026-09-07', amount: '25', wallet: 'Cash', notes: null }] },
  { person: 'كرانشي', date: '2026-08-01', wallet: 'InstaPay', principal: '1000', notes: null, repayments: [] },
];

/** الديون (debts received). Repayment wallet/amounts come from expense-sheet rows 74 and 63. */
export const DEBTS: SettlementRecord[] = [
  { person: 'بابا', date: '2026-09-08', wallet: 'Cash', principal: '1200', notes: null, repayments: [{ date: '2026-09-16', amount: '1200', wallet: 'InstaPay', notes: 'سداد سلفة بابا' }] },
  { person: 'عبد الناصر', date: '2026-09-12', wallet: 'Cash', principal: '200', notes: null, repayments: [{ date: '2026-09-14', amount: '200', wallet: 'InstaPay', notes: 'سداد دين لأحمد عبد الناصر (200+70)' }] },
  { person: 'عبد الناصر', date: '2026-09-12', wallet: 'InstaPay', principal: '70', notes: null, repayments: [{ date: '2026-09-14', amount: '70', wallet: 'InstaPay', notes: 'سداد دين لأحمد عبد الناصر (200+70)' }] },
];

/**
 * الجمعيات. `currentInstallment` = installments paid up to and including
 * October 2026; their payments are already in the expense sheet under
 * «جمعيات» (9/1: 3,000 + 2,000 + 1,000; 10/1: 6,000), so no extra expenses
 * are generated. No turn numbers or payouts exist in the workbook.
 *
 * Correction (confirmed by the owner: "3 جمعيات بدفع كل شهر 6000 اجمالي"):
 * the workbook's counter for الجمعية الثالثة says 3, but its 2,000 is paid
 * every month — September (row 7) and October (inside row 119, 6,000 =
 * 1,000 + 3,000 + 2,000). From a July start that is installment #4 by
 * October, exactly like the other two counters (7 and 11) already include
 * October. The workbook value 3 was the September figure, not updated.
 */
export const ASSOCIATIONS = [
  { name: 'الجمعية الأولى', installmentAmount: '1000', installmentsCount: 10, currentInstallment: 7, startDate: '2026-04-01' },
  { name: 'الجمعية الثانية (فرد ونصف)', installmentAmount: '3000', installmentsCount: 20, currentInstallment: 11, startDate: '2025-12-01' },
  { name: 'الجمعية الثالثة', installmentAmount: '2000', installmentsCount: 10, currentInstallment: 4, startDate: '2026-07-01' },
];

/** The workbook's own association table, kept for the reconciliation report/tests. */
export const WORKBOOK_ASSOCIATION_TABLE = [
  { name: 'الجمعية الأولى', current: 7, total: '10000', paid: '7000', remaining: '3000', end: '2027-01-01' },
  { name: 'الجمعية الثانية (فرد ونصف)', current: 11, total: '60000', paid: '33000', remaining: '27000', end: '2027-07-01' },
  { name: 'الجمعية الثالثة', current: 3, total: '20000', paid: '6000', remaining: '14000', end: '2027-04-01' },
];

/** Figures shown by the workbook, used to verify the import. */
export const WORKBOOK_FIGURES = {
  currentPeriod: { year: 2026, month: 10 },
  october: { income: '8950.00', expenses: '9405.00', incomeDay1: '8950.00', incomeDay16: '0.00', totalBudget: '15700.00', budgetRemaining: '6295.00' },
  allTime: { income: '34070.00', expenses: '35664.00' },
  walletBalances: { Cash: '430.00', InstaPay: '11.00', 'Vodafone Cash': '0.00', Fawry: '151.00' } as Record<string, string>,
  totalBalance: '592.00',
  /** The workbook's wallet sheet: expenses per wallet include the «سلف» rows. */
  walletSheet: {
    Cash: { opening: '655', income: '0', expenses: '5605', transfersIn: '5745', transfersOut: '1790', loanRecovered: '25', debtsReceived: '1400' },
    InstaPay: { opening: '0', income: '7680', expenses: '25754', transfersIn: '21340', transfersOut: '3325', loanRecovered: '0', debtsReceived: '70' },
    'Vodafone Cash': { opening: '50', income: '0', expenses: '50', transfersIn: '0', transfersOut: '0', loanRecovered: '0', debtsReceived: '0' },
    Fawry: { opening: '-14', income: '26390', expenses: '4255', transfersIn: '255', transfersOut: '22225', loanRecovered: '0', debtsReceived: '0' },
  } as Record<string, Record<string, string>>,
  outstandingLoans: '1000.00',
  outstandingDebts: '0.00',
  /** 3,000 + 27,000 + 12,000 (الثالثة after the correction above; the workbook shows 44,000 with its stale 3). */
  associations: { totalRemaining: '42000.00', monthlyObligation: '6000.00' },
};

// =====================================================================
// الذهب (provided by the owner, 2026-10-05)
// =====================================================================
//
// Each purchase: date, weight and total purchase price. Price per gram
// (6,900 / 6,836), sale value (7,337 / 36,685) and profit (437 / 2,505) are
// derived by the app — the sale value comes from the weight-price table
// below, exactly as the workbook looks it up. The market price per gram at
// the time of purchase was not provided, so it is left empty (commission
// shown as unknown, never guessed). Karat is not stated; the app's standard
// 24K is used for both purchases and their weight prices. Bought before
// wallet tracking started (May), so no wallet is charged.

export const GOLD_PURCHASES = [
  { date: '2026-05-07', weightGrams: '1', purchasePrice: '6900' },
  { date: '2026-05-07', weightGrams: '5', purchasePrice: '34180' },
];

/** Current sale value per piece = (sell price 7,308.50 + cashback 28.50) × weight. */
export const GOLD_WEIGHT_PRICES = [
  { karat: 24, weightGrams: '1', salePrice: '7337' },
  { karat: 24, weightGrams: '5', salePrice: '36685' },
];

/** Today's calculator prices. */
export const GOLD_MARKET_PRICE = { date: '2026-10-05', karat: 24, buyPricePerGram: '7251.50', sellPricePerGram: '7308.50', cashbackPerGram: '28.50' };

export const GOLD_FIGURES = {
  count: 2,
  totalGrams: '6.000',
  totalInvested: '41080.00',
  estimatedCurrentValue: '44022.00',
  totalProfit: '2942.00',
  profitPercent: '7.1616',
  averagePricePerGram: '6846.67',
  perPurchase: [
    { pricePerGram: '6900.00', saleValue: '7337.00', profit: '437.00' },
    { pricePerGram: '6836.00', saleValue: '36685.00', profit: '2505.00' },
  ],
};

// =====================================================================
// الشهادات البنكية (provided by the owner, 2026-10-05) — 9 certificates
// =====================================================================
//
// All are 3-year certificates: issue date = maturity − 3 years, matching the
// given issue dates. Quarterly / total returns are derived (exact). The
// certificate number is the row number given (1–9); no bank name or funding
// wallet was provided (bought before wallet tracking started). No return has
// been recorded as received yet ("actually received so far: 0").

export const CERTIFICATES = [
  { certificateNumber: '1', principal: '5000', annualRatePercent: '19', issueDate: '2023-11-12', maturityDate: '2026-11-12', durationYears: 3, quarterlyReturn: '237.50', totalReturn: '2850.00' },
  { certificateNumber: '2', principal: '10000', annualRatePercent: '21.25', issueDate: '2024-03-11', maturityDate: '2027-03-11', durationYears: 3, quarterlyReturn: '531.25', totalReturn: '6375.00' },
  { certificateNumber: '3', principal: '10000', annualRatePercent: '21.25', issueDate: '2024-03-11', maturityDate: '2027-03-11', durationYears: 3, quarterlyReturn: '531.25', totalReturn: '6375.00' },
  { certificateNumber: '4', principal: '10000', annualRatePercent: '21.25', issueDate: '2024-03-11', maturityDate: '2027-03-11', durationYears: 3, quarterlyReturn: '531.25', totalReturn: '6375.00' },
  { certificateNumber: '5', principal: '3000', annualRatePercent: '21.25', issueDate: '2024-12-23', maturityDate: '2027-12-23', durationYears: 3, quarterlyReturn: '159.375', totalReturn: '1912.50' },
  { certificateNumber: '6', principal: '3000', annualRatePercent: '21.25', issueDate: '2025-01-20', maturityDate: '2028-01-20', durationYears: 3, quarterlyReturn: '159.375', totalReturn: '1912.50' },
  { certificateNumber: '7', principal: '2000', annualRatePercent: '21.25', issueDate: '2025-02-18', maturityDate: '2028-02-18', durationYears: 3, quarterlyReturn: '106.25', totalReturn: '1275.00' },
  { certificateNumber: '8', principal: '7000', annualRatePercent: '21.25', issueDate: '2025-08-10', maturityDate: '2028-08-10', durationYears: 3, quarterlyReturn: '371.875', totalReturn: '4462.50' },
  { certificateNumber: '9', principal: '5000', annualRatePercent: '21.25', issueDate: '2025-08-10', maturityDate: '2028-08-10', durationYears: 3, quarterlyReturn: '265.625', totalReturn: '3187.50' },
];

export const CERTIFICATE_FIGURES = {
  count: 9,
  totalPrincipal: '55000.00',
  totalQuarterlyReturn: '2893.75',
  /** The same nine certificates' one-year return: 2,893.75 × 4. */
  totalAnnualReturn: '11575.00',
  totalExpectedReturns: '34725.00',
  maturityPrincipal: '55000.00',
  totalMaturityValue: '89725.00',
  totalReceivedReturns: '0.00',
};
