/**
 * The product guide's data model — the single source of truth for what the
 * landing page and the tutorial document: every topic names the app routes it
 * covers, the source files whose changes can make it stale, how to take its
 * screenshot, and its content in both languages.
 *
 * Long-form guide text is written as Arabic / English pairs (`L(ar, en)`) and
 * picked by the account's language at render time (`loc`), instead of one
 * dictionary entry per sentence: a writer edits a topic in one place and the
 * docs check refuses a topic missing either language. Short interface labels
 * still go through `t()` like the rest of the app.
 */
import { currentLanguage } from '@pfm/shared';

export interface Localized {
  ar: string;
  en: string;
}

export const L = (ar: string, en: string): Localized => ({ ar, en });

/** The text in the account's (or visitor's) language. */
export const loc = (v: Localized): string => (currentLanguage() === 'en' ? v.en : v.ar);

export type GuideCategoryId = 'start' | 'daily' | 'planning' | 'obligations' | 'invest' | 'freelance' | 'insights' | 'account';

export interface GuideCategory {
  id: GuideCategoryId;
  title: Localized;
  summary: Localized;
}

/** One step before the screenshot is taken: click a button / tab by its accessible name, or wait. */
export type ShotStep = { click: Localized } | { wait: number };

export interface GuideShot {
  /**
   * The app path to open. `{name}` placeholders are ids of the demo records
   * the capture script seeds (card, plan, portfolio, client, project, offering).
   */
  path: string;
  steps?: ShotStep[];
  /** Taken signed out (sign-in pages). */
  signedOut?: boolean;
  /** Taken with a brand-new account (the first-run wizard). */
  freshAccount?: boolean;
  /** Taken with the Pro demo account (Pro-only screens; the main demo account stays Free). */
  pro?: boolean;
}

export interface GuideWorkflow {
  title: Localized;
  steps: Localized[];
}

export interface GuideTopic {
  id: string;
  category: GuideCategoryId;
  /** App route patterns this topic documents (as declared in App.tsx / the settings tabs). */
  routes: string[];
  title: Localized;
  /** One sentence: what it is. */
  summary: Localized;
  /** Why and when to use it. */
  purpose: Localized;
  /** What is on the screen. */
  elements: Localized[];
  /** Step-by-step instructions for the important tasks. */
  workflows: GuideWorkflow[];
  /** Inputs, validation and calculations. */
  rules: Localized[];
  /** Limitations, warnings and financial consequences. */
  cautions: Localized[];
  /** Related topic ids. */
  related: string[];
  /**
   * Repo-relative files or directories that implement the page. When their
   * content changes, the topic's screenshots and text are flagged for review.
   */
  sources: string[];
  shot: GuideShot;
  /** Extra search words (synonyms people type). */
  keywords?: Localized;
}
