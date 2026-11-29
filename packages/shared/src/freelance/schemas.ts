/** Freelance management: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import { entityId, hexColor, isoDate, nonNegativeMoney, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import {
  FREELANCE_OBLIGATION_STATUSES,
  FREELANCE_PRIORITIES,
  FREELANCE_PROJECT_STATUSES,
  FREELANCE_RECEIPT_METHODS,
  FREELANCE_STAGE_STATUSES,
  type FreelanceObligationStatus,
  type FreelancePriority,
  type FreelanceProjectStatus,
  type FreelanceReceiptMethod,
  type FreelanceStageStatus,
  type ProjectFigures,
} from './engine';
import { t } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
const tagIds = z.array(entityId).max(20, { error: t('حتى 20 وسماً') }).default([]);
const requestId = z.uuid({ error: t('قيمة غير صالحة') }).optional();
const optionalEmail = z
  .union([z.literal(''), z.null(), z.email({ error: t('أدخل بريداً إلكترونياً صحيحاً') }).max(254)])
  .optional()
  .transform((v) => (v ? v.trim().toLowerCase() : null));

// ---------------------------------------------------------------- tags

export const freelanceTagSchema = z.object({ name: requiredText(40), color: hexColor.nullish().transform((v) => v ?? null) }).strict();
export type FreelanceTagInput = z.output<typeof freelanceTagSchema>;

// ---------------------------------------------------------------- clients

/** Only the name is required: contact details are optional. */
export const freelanceClientSchema = z
  .object({
    name: requiredText(120),
    company: optionalText(120),
    email: optionalEmail,
    phone: optionalText(30),
    notes: optionalText(2000),
    tagIds,
  })
  .strict();
export type FreelanceClientInput = z.output<typeof freelanceClientSchema>;

// ---------------------------------------------------------------- projects

export const freelanceProjectSchema = z
  .object({
    clientId: entityId,
    name: requiredText(150),
    description: optionalText(2000),
    serviceType: optionalText(80),
    /** What the client agreed to pay (not cash, not income). */
    agreedAmount: nonNegativeMoney,
    currency: z.literal('EGP', { error: t('العملة المدعومة: الجنيه المصري') }).default('EGP'),
    status: choice(FREELANCE_PROJECT_STATUSES).default('active'),
    priority: choice(FREELANCE_PRIORITIES).default('medium'),
    startDate: optionalIsoDate,
    deadline: optionalIsoDate,
    notes: optionalText(4000),
    tagIds,
    /** On creation only: the project's own stages, in order (names). */
    stages: z.array(requiredText(120)).max(30).optional(),
  })
  .strict()
  .refine((v) => !v.startDate || !v.deadline || v.deadline >= v.startDate, { error: t('الموعد النهائي لا يسبق تاريخ البدء'), path: ['deadline'] });
export type FreelanceProjectInput = z.output<typeof freelanceProjectSchema>;

// ---------------------------------------------------------------- stages

export const freelanceStageSchema = z
  .object({
    name: requiredText(120),
    description: optionalText(2000),
    status: choice(FREELANCE_STAGE_STATUSES).default('todo'),
    startDate: optionalIsoDate,
    dueDate: optionalIsoDate,
    completedAt: optionalIsoDate,
    notes: optionalText(2000),
  })
  .strict()
  .refine((v) => !v.startDate || !v.dueDate || v.dueDate >= v.startDate, { error: t('تاريخ الاستحقاق لا يسبق تاريخ البدء'), path: ['dueDate'] });
export type FreelanceStageInput = z.output<typeof freelanceStageSchema>;

/** The project's stages in their new order (every stage, once). */
export const freelanceStageOrderSchema = z.object({ stageIds: z.array(entityId).min(1).max(200) }).strict();

// ---------------------------------------------------------------- obligations

export const freelanceObligationSchema = z
  .object({
    stageId: optionalEntityId,
    description: requiredText(200),
    amount: positiveMoney,
    dueDate: isoDate,
    notes: optionalText(2000),
  })
  .strict();
export type FreelanceObligationInput = z.output<typeof freelanceObligationSchema>;

export const freelanceReasonSchema = z.object({ reason: requiredText(300) }).strict();

// ---------------------------------------------------------------- receipts

/**
 * One actual collection, its method chosen each time: 'no_wallet' — recorded
 * only (no wallet, no income); 'wallet' — the wallet and the income source of
 * the income it creates. Without an obligation it is an advance on the project.
 */
export const freelanceReceiptSchema = z
  .object({
    obligationId: optionalEntityId,
    amount: positiveMoney,
    date: isoDate,
    method: choice(FREELANCE_RECEIPT_METHODS),
    walletId: optionalEntityId,
    incomeSourceId: optionalEntityId,
    notes: optionalText(1000),
    requestId,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.method === 'wallet') {
      if (v.walletId === null) ctx.addIssue({ code: 'custom', path: ['walletId'], message: t('اختر المحفظة التي يُضاف إليها التحصيل') });
      if (v.incomeSourceId === null) ctx.addIssue({ code: 'custom', path: ['incomeSourceId'], message: t('اختر مصدر الدخل') });
    } else {
      if (v.walletId !== null) ctx.addIssue({ code: 'custom', path: ['walletId'], message: t('التحصيل بدون محفظة لا يضيف المبلغ لأي محفظة — لا تختر محفظة') });
      if (v.incomeSourceId !== null) ctx.addIssue({ code: 'custom', path: ['incomeSourceId'], message: t('التحصيل بدون محفظة لا يُسجَّل دخلاً') });
    }
  });
export type FreelanceReceiptInput = z.output<typeof freelanceReceiptSchema>;

export const freelanceObligationsQuerySchema = z.object({
  date: isoDate.optional(),
  status: z.enum([...FREELANCE_OBLIGATION_STATUSES, 'open']).optional(),
  projectId: z.coerce.number().int().positive().optional(),
  clientId: z.coerce.number().int().positive().optional(),
});
export type FreelanceObligationsQuery = z.output<typeof freelanceObligationsQuerySchema>;

// ---------------------------------------------------------------- API types

export interface FreelanceTagRef {
  id: number;
  name: string;
  color: string | null;
}

export interface FreelanceTag extends FreelanceTagRef {
  clientCount: number;
  projectCount: number;
}

export interface FreelanceMoneySummary {
  contractValue: MoneyString;
  collected: MoneyString;
  collectedToWallet: MoneyString;
  collectedOffWallet: MoneyString;
  outstanding: MoneyString;
  overdue: MoneyString;
}

export interface FreelanceClient {
  id: number;
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  archivedAt: string | null;
  tags: FreelanceTagRef[];
  projectCount: number;
  activeProjects: number;
  overdueCount: number;
  figures: FreelanceMoneySummary;
  createdAt: string;
  updatedAt: string;
}

export interface FreelanceClientDetail extends FreelanceClient {
  projects: FreelanceProjectSummary[];
}

/**
 * What deleting a client removes with it: its projects and everything recorded under them. A collection into a
 * wallet takes its income record with it, so that wallet's balance goes down by the amount (per wallet below).
 */
export interface FreelanceClientDeletion {
  clientId: number;
  name: string;
  projects: number;
  stages: number;
  obligations: number;
  /** Every collection, valid or reversed. */
  receipts: number;
  /** Income records removed with their collections, per wallet (in the wallet's currency). */
  walletIncome: { walletId: number; walletName: string; currency: string; amount: MoneyString; count: number }[];
}

export interface FreelanceProjectSummary {
  id: number;
  clientId: number;
  clientName: string;
  name: string;
  description: string | null;
  serviceType: string | null;
  agreedAmount: MoneyString;
  /** The account's ledger currency when the project was created. */
  currency: string;
  status: FreelanceProjectStatus;
  priority: FreelancePriority;
  startDate: IsoDate | null;
  deadline: IsoDate | null;
  /** Days to the deadline (negative: past); null without one. */
  daysToDeadline: number | null;
  notes: string | null;
  archivedAt: string | null;
  tags: FreelanceTagRef[];
  figures: ProjectFigures;
  stages: { total: number; done: number };
  /** Stage progress, % of non-cancelled stages done (null without stages). */
  progress: number | null;
  nextDue: { obligationId: number; dueDate: IsoDate; remaining: MoneyString } | null;
  createdAt: string;
  updatedAt: string;
}

export interface FreelanceStage {
  id: number;
  projectId: number;
  name: string;
  description: string | null;
  position: number;
  status: FreelanceStageStatus;
  startDate: IsoDate | null;
  dueDate: IsoDate | null;
  completedAt: IsoDate | null;
  notes: string | null;
  /** Obligations linked to this stage (a stage never moves money itself). */
  obligationIds: number[];
}

export interface FreelanceReceipt {
  id: number;
  projectId: number;
  obligationId: number | null;
  amount: MoneyString;
  date: IsoDate;
  method: FreelanceReceiptMethod;
  walletId: number | null;
  walletName: string | null;
  incomeSourceId: number | null;
  incomeSourceName: string | null;
  /** The income it created (wallet receipts, while valid). */
  incomeTransactionId: number | null;
  notes: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

export interface FreelanceObligation {
  id: number;
  projectId: number;
  projectName: string;
  clientId: number;
  clientName: string;
  stageId: number | null;
  stageName: string | null;
  description: string;
  amount: MoneyString;
  dueDate: IsoDate;
  notes: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  collected: MoneyString;
  remaining: MoneyString;
  status: FreelanceObligationStatus;
  daysOverdue: number;
}

export interface FreelanceObligationDetail extends FreelanceObligation {
  /** Every receipt, reversed ones included (marked). */
  receipts: FreelanceReceipt[];
}

export type FreelanceEventKind =
  | 'created'
  | 'edited'
  | 'status_changed'
  | 'archived'
  | 'restored'
  | 'stage_added'
  | 'stage_edited'
  | 'stage_status'
  | 'stages_reordered'
  | 'obligation_added'
  | 'obligation_edited'
  | 'obligation_cancelled'
  | 'obligation_reopened'
  | 'receipt_recorded'
  | 'receipt_reversed';

export interface FreelanceEvent {
  id: number;
  projectId: number;
  projectName?: string;
  kind: FreelanceEventKind;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface FreelanceProjectDetail extends FreelanceProjectSummary {
  stagesList: FreelanceStage[];
  obligations: FreelanceObligation[];
  receipts: FreelanceReceipt[];
  events: FreelanceEvent[];
}

export interface FreelanceOverview {
  kpis: FreelanceMoneySummary & {
    activeProjects: number;
    overdueCount: number;
    unscheduled: MoneyString;
  };
  /** Collected per month (last 12 months, oldest first): all, into wallets, without a wallet. */
  monthly: { month: string; collected: MoneyString; toWallet: MoneyString; offWallet: MoneyString }[];
  overdue: FreelanceObligation[];
  upcoming: FreelanceObligation[];
  deadlines: FreelanceProjectSummary[];
  recent: FreelanceEvent[];
}
