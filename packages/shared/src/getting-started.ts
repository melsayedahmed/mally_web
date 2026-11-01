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
}

export const gettingStartedUpdateSchema = z
  .object({
    dismissed: z.boolean().optional(),
    tourSeen: z.boolean().optional(),
  })
  .refine((v) => v.dismissed !== undefined || v.tourSeen !== undefined, { error: 'لا يوجد ما يُحفظ' });
export type GettingStartedUpdate = z.infer<typeof gettingStartedUpdateSchema>;
