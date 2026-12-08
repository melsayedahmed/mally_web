/**
 * Bank message templates (P2): the administrator teaches the app how each bank writes its messages. A preview turns
 * a pasted message and its values into a template and reads the message back with it — nothing is stored; saving
 * stores the template only (never the message). Every phone reads the active ones.
 */
import {
  SMS_TEMPLATE_PROBLEMS,
  type SmsTemplate,
  type SmsTemplateCreateInput,
  type SmsTemplatePreviewInput,
  buildSmsTemplate,
  matchSmsTemplate,
  type smsTemplateCreateSchema,
  type smsTemplateUpdateSchema,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Queryable } from '../db/client';
import { HttpError, NotFoundError, ValidationError } from '../lib/errors';
import { mapRow, mapRows } from '../lib/rows';

const COLUMNS = `id, sender, direction, trim(currency) AS currency, template, active, created_at, updated_at`;

export async function listTemplates(q: Queryable, { activeOnly = false } = {}): Promise<SmsTemplate[]> {
  const { rows } = await q.query(`SELECT ${COLUMNS} FROM sms_templates ${activeOnly ? 'WHERE active' : ''} ORDER BY lower(sender), id`);
  return mapRows<SmsTemplate>(rows);
}

/** The template a message makes, and what it reads back from that message (to check before saving). */
export function previewTemplate(input: SmsTemplatePreviewInput) {
  const built = buildSmsTemplate(input.sample, { amount: String(input.amount), card: input.card ?? null, merchant: input.merchant ?? null });
  if ('problem' in built) {
    const field = { amount_not_found: 'amount', card_not_found: 'card', merchant_not_found: 'merchant', too_short: 'sample' }[built.problem];
    throw new ValidationError({ [field]: SMS_TEMPLATE_PROBLEMS[built.problem] });
  }
  return { template: built.template, reads: matchSmsTemplate(built.template, input.sample) };
}

const duplicate = () => new HttpError(409, 'CONFLICT', 'القالب ده موجود بالفعل لنفس المرسل', { template: 'القالب ده موجود بالفعل لنفس المرسل' });

export async function createTemplate(q: Queryable, input: z.output<typeof smsTemplateCreateSchema>, adminId: number): Promise<SmsTemplate> {
  try {
    const { rows } = await q.query(
      `INSERT INTO sms_templates (sender, direction, currency, template, active, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      [input.sender, input.direction, input.currency, input.template, input.active, adminId],
    );
    return mapRow<SmsTemplate>(rows[0]!);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw duplicate();
    throw e;
  }
}

export async function updateTemplate(q: Queryable, id: number, patch: z.output<typeof smsTemplateUpdateSchema>): Promise<SmsTemplate> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, column] of [['sender', 'sender'], ['direction', 'direction'], ['currency', 'currency'], ['template', 'template'], ['active', 'active']] as const) {
    if (patch[key] === undefined) continue;
    params.push(patch[key]);
    sets.push(`${column} = $${params.length}`);
  }
  if (sets.length === 0) return getTemplate(q, id);
  params.push(id);
  try {
    const { rows } = await q.query(`UPDATE sms_templates SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${COLUMNS}`, params);
    if (!rows[0]) throw new NotFoundError('القالب غير موجود');
    return mapRow<SmsTemplate>(rows[0]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw duplicate();
    throw e;
  }
}

export async function getTemplate(q: Queryable, id: number): Promise<SmsTemplate> {
  const { rows } = await q.query(`SELECT ${COLUMNS} FROM sms_templates WHERE id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('القالب غير موجود');
  return mapRow<SmsTemplate>(rows[0]);
}

export async function deleteTemplate(q: Queryable, id: number): Promise<SmsTemplate> {
  const { rows } = await q.query(`DELETE FROM sms_templates WHERE id = $1 RETURNING ${COLUMNS}`, [id]);
  if (!rows[0]) throw new NotFoundError('القالب غير موجود');
  return mapRow<SmsTemplate>(rows[0]);
}

export type { SmsTemplateCreateInput };
