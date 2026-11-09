/**
 * Getting started («ابدأ هنا»): after the setup wizard, a short tour of the
 * main features and a checklist of first steps — a wallet, the first income
 * and expense, a budget, and one financial record (a certificate, an
 * association, gold, a loan or debt, a card, a recurring transaction or an
 * asset). Progress is read from the account's own records, so it is always
 * true and needs no ticking; the checklist can be hidden and shown again, and
 * the tour replayed, from Settings. Stored on the account (its onboarding
 * data), so it resumes on any device.
 */
import { z } from 'zod';

export const GETTING_STARTED_STEPS = ['wallet', 'income', 'expense', 'budget', 'record'] as const;
export type GettingStartedStep = (typeof GETTING_STARTED_STEPS)[number];

/**
 * First-use hints: one short note per feature, shown once to an account the
 * first time it opens that feature (see the web app's FirstUseHint). Only
 * these ids are stored, in the account's onboarding data — never anything
 * financial.
 */
export const FIRST_USE_HINTS = ['wallets', 'budgets', 'transactions', 'installments', 'loans', 'metals', 'investments', 'intelligence', 'strategy-lab', 'reports'] as const;
export type FirstUseHintId = (typeof FIRST_USE_HINTS)[number];

/** The tour runs by itself only for new accounts: those that finished setup within this many days. */
export const TOUR_AUTO_DAYS = 14;

export interface GettingStartedState {
  steps: Record<GettingStartedStep, boolean>;
  done: number;
  total: number;
  /** Every step is done. */
  complete: boolean;
  /** The checklist was hidden by the user (shown again from Settings). */
  dismissed: boolean;
  /** Show the checklist on the dashboard (not hidden, not complete). */
  showChecklist: boolean;
  /** Start the tour by itself (a new account that hasn't seen it). */
  showTour: boolean;
  tourSeen: boolean;
  /** First-use hints this account has already been shown (each appears once). */
  hintsSeen: FirstUseHintId[];
}

export const gettingStartedUpdateSchema = z
  .object({
    dismissed: z.boolean().optional(),
    tourSeen: z.boolean().optional(),
    /** A first-use hint was shown: remember it, so it never appears again for this account. */
    hintSeen: z.enum(FIRST_USE_HINTS).optional(),
  })
  .refine((v) => v.dismissed !== undefined || v.tourSeen !== undefined || v.hintSeen !== undefined, { error: 'لا يوجد ما يُحفظ' });
export type GettingStartedUpdate = z.infer<typeof gettingStartedUpdateSchema>;
