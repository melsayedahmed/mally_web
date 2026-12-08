/**
 * Bank message templates (P2): the administrator teaches the app how a bank writes its messages. They paste one
 * message and say what in it is the amount (and the card's last four digits and the shop, when there are): the
 * message becomes a template — those values become {amount} / {card} / {merchant}, every other number (a date, a
 * balance, a reference) becomes {#}, the words stay as the bank writes them. The message itself is never kept.
 *
 * The phone (the direct-download Android build, when the user turned «رسائل البنك» on) downloads the active
 * templates and tries those of the message's sender before its general reading. The Dart side
 * (lib/data/sms/sms_templates.dart) works exactly as this one; both are tested on the same messages.
 */
import { z } from 'zod';
import { t } from './i18n';
import { positiveMoney } from './validation/primitives';

export const SMS_TEMPLATE_DIRECTIONS = ['debit', 'credit'] as const;
export type SmsTemplateDirection = (typeof SMS_TEMPLATE_DIRECTIONS)[number];
export const SMS_TEMPLATE_CURRENCIES = ['EGP', 'USD', 'EUR', 'SAR', 'AED', 'GBP'] as const;

export interface SmsTemplate {
  id: number;
  /** The sender's name as the phone shows it («NBE», «CIB», «InstaPay»). */
  sender: string;
  direction: SmsTemplateDirection;
  currency: (typeof SMS_TEMPLATE_CURRENCIES)[number];
  /** The bank's words with {amount}, {card}, {merchant} and {#} in place of the message's values. */
  template: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Arabic digits as Latin ones, Arabic decimal and thousands marks as «.» and «,», one space between words. */
export function normalizeSms(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const plain = (n: string) => n.replace(/,/g, '');
const sameNumber = (a: string, b: string) => {
  const x = Number(plain(a));
  const y = Number(plain(b));
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
};

export type SmsTemplateProblem = 'amount_not_found' | 'card_not_found' | 'merchant_not_found' | 'too_short';
export const SMS_TEMPLATE_PROBLEMS: Record<SmsTemplateProblem, string> = {
  amount_not_found: t('المبلغ ده مش موجود في الرسالة — اكتبه زي ما هو فيها'),
  card_not_found: t('آخر 4 أرقام دول مش موجودين في الرسالة'),
  merchant_not_found: t('اسم التاجر ده مش موجود في الرسالة — انسخه منها زي ما هو'),
  too_short: t('الرسالة قصيرة جداً عشان تبقى قالب'),
};

/** A message and its values → a template, or what is wrong. */
export function buildSmsTemplate(sample: string, values: { amount: string; card?: string | null; merchant?: string | null }): { template: string } | { problem: SmsTemplateProblem } {
  const text = normalizeSms(sample);
  const spans: { start: number; end: number; token: string }[] = [];
  const numbers = [...text.matchAll(NUMBER)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, value: m[0].replace(/[.,]$/, '') }));
  for (const n of numbers) n.end = n.start + n.value.length;

  const amount = numbers.find((n) => sameNumber(n.value, normalizeSms(values.amount)));
  if (!amount) return { problem: 'amount_not_found' };
  spans.push({ start: amount.start, end: amount.end, token: '{amount}' });

  const card = values.card?.trim();
  if (card) {
    // The card's last four: a number ending in them (a masked «****4821» or a «4821» of its own), not the amount.
    const n = numbers.find((x) => x !== amount && plain(x.value).endsWith(card));
    if (!n) return { problem: 'card_not_found' };
    spans.push({ start: n.end - card.length, end: n.end, token: '{card}' });
    if (n.end - card.length > n.start) spans.push({ start: n.start, end: n.end - card.length, token: '{#}' });
  }

  const merchant = values.merchant ? normalizeSms(values.merchant) : '';
  if (merchant) {
    const at = text.toLowerCase().indexOf(merchant.toLowerCase());
    if (at < 0) return { problem: 'merchant_not_found' };
    spans.push({ start: at, end: at + merchant.length, token: '{merchant}' });
  }

  // Every other number: any number.
  for (const n of numbers) if (!spans.some((s) => s.start < n.end && n.start < s.end)) spans.push({ start: n.start, end: n.end, token: '{#}' });

  spans.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const s of spans) {
    if (s.start < at) continue; // Overlaps an earlier span (a merchant containing a number): the earlier one wins.
    out += text.slice(at, s.start) + s.token;
    at = s.end;
  }
  out += text.slice(at);
  const words = out.replace(/\{(amount|card|merchant|#)\}/g, '').replace(/[^\p{L}]/gu, '');
  if (words.length < 6) return { problem: 'too_short' };
  return { template: out };
}

const TOKEN = /\{(amount|card|merchant|#)\}/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The template as a pattern: its words as the bank writes them (spacing aside), its values as groups. */
export function compileSmsTemplate(template: string): RegExp {
  let source = '';
  let at = 0;
  const parts = [...template.matchAll(TOKEN)];
  parts.forEach((m, i) => {
    source += escape(template.slice(at, m.index!)).replace(/ /g, '\\s*');
    const last = i === parts.length - 1 && template.slice(m.index! + m[0].length).trim() === '';
    source += {
      amount: '(?<amount>\\d[\\d,]*(?:\\.\\d{1,2})?)',
      card: '(?<card>\\d{4})',
      merchant: last ? '(?<merchant>.+)' : '(?<merchant>.+?)',
      '#': '\\d[\\d,./:\\-]*',
    }[m[1] as 'amount' | 'card' | 'merchant' | '#'];
    at = m.index! + m[0].length;
  });
  source += escape(template.slice(at)).replace(/ /g, '\\s*');
  return new RegExp(source, 'iu');
}

/** What a message says by a template, or null when it isn't written that way. */
export function matchSmsTemplate(template: string, message: string): { amount: string; card: string | null; merchant: string | null } | null {
  const m = compileSmsTemplate(template).exec(normalizeSms(message));
  if (!m?.groups?.amount) return null;
  const amount = plain(m.groups.amount).replace(/\.$/, '');
  if (!(Number(amount) > 0)) return null;
  return { amount, card: m.groups.card ?? null, merchant: m.groups.merchant?.trim() || null };
}

// ---------------------------------------------------------------- the administrator's forms

const sender = z.string().trim().min(2, t('اسم المرسل قصير')).max(40, t('اسم المرسل طويل'));

export const smsTemplatePreviewSchema = z
  .object({
    sample: z.string().trim().min(10, t('الصق رسالة البنك كاملة')).max(1000, t('الرسالة طويلة جداً')),
    amount: positiveMoney,
    card: z.string().trim().regex(/^\d{4}$/, t('آخر 4 أرقام فقط')).nullable().optional(),
    merchant: z.string().trim().max(60).nullable().optional(),
  })
  .strict();
export type SmsTemplatePreviewInput = z.input<typeof smsTemplatePreviewSchema>;

export const smsTemplateCreateSchema = z
  .object({
    sender,
    direction: z.enum(SMS_TEMPLATE_DIRECTIONS),
    currency: z.enum(SMS_TEMPLATE_CURRENCIES).default('EGP'),
    template: z.string().trim().min(10).max(1000).refine((s) => s.includes('{amount}'), t('القالب لازم يكون فيه {amount}')),
    active: z.boolean().default(true),
  })
  .strict();
export type SmsTemplateCreateInput = z.input<typeof smsTemplateCreateSchema>;

export const smsTemplateUpdateSchema = smsTemplateCreateSchema.partial().strict();

/** Try a message on every active template (the administrator's check, and the phone's order: the sender's first). */
export function readWithTemplates(templates: readonly Pick<SmsTemplate, 'id' | 'sender' | 'direction' | 'currency' | 'template' | 'active'>[], message: string, senderName?: string) {
  const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const from = senderName ? fold(senderName) : null;
  const ordered = [...templates.filter((x) => x.active)].sort((a, b) => Number(from !== null && fold(b.sender) === from) - Number(from !== null && fold(a.sender) === from));
  for (const tpl of ordered) {
    const m = matchSmsTemplate(tpl.template, message);
    if (m) return { templateId: tpl.id, sender: tpl.sender, direction: tpl.direction, currency: tpl.currency, ...m };
  }
  return null;
}
