/** Loans (سلف) and debts (ديون) share one set of screens; their wording lives here. */
import { debtCreateSchema, debtUpdateSchema, loanCreateSchema, loanUpdateSchema } from '@pfm/shared';
import { t } from '@pfm/shared';

export type SettlementKind = 'loan' | 'debt';

export interface SettlementConfig {
  kind: SettlementKind;
  path: 'loans' | 'debts';
  /** Body field holding the person's name. */
  personField: 'borrowerName' | 'lenderName';
  personLabel: string;
  noun: string;
  addLabel: string;
  dateLabel: string;
  walletLabel: string;
  dueLabel: string;
  repayAction: string;
  repaymentNoun: string;
  repaymentWalletLabel: string;
  outstandingLabel: string;
  periodPrincipalLabel: string;
  periodRepaidLabel: string;
  explanation: string;
  /** Helper text of the two recording choices. */
  withWalletHint: string;
  recordOnlyHint: string;
  createSchema: typeof loanCreateSchema | typeof debtCreateSchema;
  updateSchema: typeof loanUpdateSchema | typeof debtUpdateSchema;
}

export const SETTLEMENT_CONFIG: Record<SettlementKind, SettlementConfig> = {
  loan: {
    kind: 'loan',
    path: 'loans',
    personField: 'borrowerName',
    personLabel: t('اسم الشخص'),
    noun: t('السلفة'),
    addLabel: t('إضافة سلفة'),
    dateLabel: t('تاريخ الإعطاء'),
    walletLabel: t('المحفظة المستخدمة'),
    dueLabel: t('تاريخ الرد المتوقع'),
    repayAction: t('تسجيل رد'),
    repaymentNoun: t('الرد'),
    repaymentWalletLabel: t('المحفظة المستلم فيها'),
    outstandingLabel: t('سلف لم تُرد'),
    periodPrincipalLabel: t('أعطيت هذا الشهر'),
    periodRepaidLabel: t('رُدّ إليك هذا الشهر'),
    explanation:
      t('السلفة مال أعطيته لشخص وسيرده لك: تقلل رصيد المحفظة وتُسجل كمستحق لك، ولا تُحتسب مصروفاً. عند ردها يزيد رصيد المحفظة المستلم فيها ولا يُحتسب ذلك دخلاً.'),
    withWalletHint: t('تدفع المبلغ الآن: يُخصم من المحفظة المختارة مرة واحدة.'),
    recordOnlyHint: t('أعطيت المبلغ من قبل: تُسجل السلفة لمتابعتها فقط دون خصم من أي محفظة. ما يُرد لاحقاً يُضاف للمحفظة التي تختارها.'),
    createSchema: loanCreateSchema,
    updateSchema: loanUpdateSchema,
  },
  debt: {
    kind: 'debt',
    path: 'debts',
    personField: 'lenderName',
    personLabel: t('اسم الشخص'),
    noun: t('الدين'),
    addLabel: t('تسجيل دين'),
    dateLabel: t('تاريخ الاستلام'),
    walletLabel: t('المحفظة المستلم فيها'),
    dueLabel: t('تاريخ السداد المتوقع'),
    repayAction: t('تسجيل سداد'),
    repaymentNoun: t('السداد'),
    repaymentWalletLabel: t('المحفظة المدفوع منها'),
    outstandingLabel: t('ديون لسه عليا'),
    periodPrincipalLabel: t('استلمت هذا الشهر'),
    periodRepaidLabel: t('سددت هذا الشهر'),
    explanation:
      t('الدين مال اقترضته: يزيد رصيد المحفظة ويُسجل كالتزام عليك، ولا يُحتسب دخلاً. عند السداد يقل رصيد المحفظة والالتزام، ولا يُحتسب السداد مصروفاً استهلاكياً.'),
    withWalletHint: t('تستلم المبلغ الآن: يُضاف إلى المحفظة المختارة مرة واحدة.'),
    recordOnlyHint: t('استلمت المبلغ من قبل (وربما صرفته): يُسجل الدين لمتابعته فقط دون إضافة لأي محفظة. كل سداد لاحق يُخصم من المحفظة التي تختارها.'),
    createSchema: debtCreateSchema,
    updateSchema: debtUpdateSchema,
  },
};
