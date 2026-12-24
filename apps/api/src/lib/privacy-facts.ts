/**
 * What the privacy policy states about this deployment, read from its own
 * configuration: provider names only — never a key, a connection string, a
 * host name of the database or any other secret. The contact address is the
 * platform's own sender address (already shown on every email it sends).
 */
import type { PrivacyFacts } from '@pfm/shared';
import type { AppConfig } from '../config';

/** The address part of "Name <address>" (or the whole value when it is a bare address). */
export function senderAddress(from: string): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from) ?? /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(from);
  const address = m?.[1]?.toLowerCase() ?? null;
  // Resend's shared test sender is nobody's inbox.
  return address && !address.endsWith('@resend.dev') ? address : null;
}

export function databaseHostOf(databaseUrl: string | undefined): PrivacyFacts['databaseHost'] {
  if (!databaseUrl) return 'local';
  let host = '';
  try {
    host = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    return 'other';
  }
  if (host.endsWith('.neon.tech')) return 'neon';
  if (host.endsWith('.supabase.co') || host.endsWith('.supabase.com')) return 'supabase';
  if (host.endsWith('.vercel-storage.com') || host.endsWith('.postgres.vercel-storage.com')) return 'vercel';
  return 'other';
}

export function privacyFactsFrom(config: AppConfig, { vercel = false }: { vercel?: boolean } = {}): PrivacyFacts {
  const emailProvider: PrivacyFacts['emailProvider'] = config.mail.smtp
    ? /(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i.test(config.mail.smtp.host)
      ? 'gmail'
      : 'smtp'
    : config.mail.resendApiKey
      ? 'resend'
      : null;
  const ai = config.ai;
  const aiProvider: PrivacyFacts['aiProvider'] = !ai
    ? null
    : ai.provider === 'openai' && ai.baseUrl && !/^https:\/\/api\.openai\.com(\/|$)/.test(ai.baseUrl)
      ? 'openai_compatible'
      : ai.provider;
  return {
    contactEmail: emailProvider ? senderAddress(config.mail.from) : null,
    aiProvider,
    aiFreeTier: ai?.freeTier ?? false,
    emailProvider,
    databaseHost: databaseHostOf(config.databaseUrl),
    hosting: vercel ? 'vercel' : 'self_hosted',
    // The provider is never called without the licence confirmation.
    marketData: config.marketData?.licenseConfirmed ? 'eodhd' : null,
    push: Boolean(config.vapid),
  };
}
