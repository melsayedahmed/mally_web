/** Loans (سلف) and debts (ديون) share one set of screens; their wording lives here. */
import { debtCreateSchema, debtUpdateSchema, loanCreateSchema, loanUpdateSchema } from '@pfm/shared';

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
  createSchema: typeof loanCreateSchema | typeof debtCreateSchema;
  updateSchema: typeof loanUpdateSchema | typeof debtUpdateSchema;
}

export const SETTLEMENT_CONFIG: Record<SettlementKind, SettlementConfig> = {
  loan: {
    kind: 'loan',
    path: 'loans',
    personField: 'borrowerName',
    personLabel: 'اسم الشخص',
    noun: 'السلفة',
    addLabel: 'إضافة سلفة',
    dateLabel: 'تاريخ الإعطاء',
    walletLabel: 'المحفظة المستخدمة',
    dueLabel: 'تاريخ الرد المتوقع',
    repayAction: 'تسجيل رد',
    repaymentNoun: 'الرد',
    repaymentWalletLabel: 'المحفظة المستلم فيها',
    outstandingLabel: 'سلف لم تُرد',
    periodPrincipalLabel: 'أعطيت هذا الشهر',
    periodRepaidLabel: 'رُدّ إليك هذا الشهر',
    explanation:
      'السلفة مال أعطيته لشخص وسيرده لك: تقلل رصيد المحفظة وتُسجل كمستحق لك، ولا تُحتسب مصروفاً. عند ردها يزيد رصيد المحفظة المستلم فيها ولا يُحتسب ذلك دخلاً.',
    createSchema: loanCreateSchema,
    updateSchema: loanUpdateSchema,
  },
  debt: {
    kind: 'debt',
    path: 'debts',
    personField: 'lenderName',
    personLabel: 'اسم الشخص',
    noun: 'الدين',
    addLabel: 'تسجيل دين',
    dateLabel: 'تاريخ الاستلام',
    walletLabel: 'المحفظة المستلم فيها',
    dueLabel: 'تاريخ السداد المتوقع',
    repayAction: 'تسجيل سداد',
    repaymentNoun: 'السداد',
    repaymentWalletLabel: 'المحفظة المدفوع منها',
    outstandingLabel: 'ديون لسه عليا',
    periodPrincipalLabel: 'استلمت هذا الشهر',
    periodRepaidLabel: 'سددت هذا الشهر',
    explanation:
      'الدين مال اقترضته: يزيد رصيد المحفظة ويُسجل كالتزام عليك، ولا يُحتسب دخلاً. عند السداد يقل رصيد المحفظة والالتزام، ولا يُحتسب السداد مصروفاً استهلاكياً.',
    createSchema: debtCreateSchema,
    updateSchema: debtUpdateSchema,
  },
};
