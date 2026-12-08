/**
 * Bank message templates (P2): only an administrator previews, adds, edits and removes them; a preview stores
 * nothing; a template never holds the pasted message; every signed-in account reads the active ones (read only);
 * each change is in security_events without the message. Every message here is invented.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { type TestContext, createTestContext, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => ctx?.close());

async function asAdmin() {
  ctx = await createTestContext();
  await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
}
const SAMPLE = 'تم خصم مبلغ 1,250.50 جنيه من بطاقتكم رقم ****4821 لدى كارفور في 08/12/2026. الرصيد المتاح 5,000.00 جنيه';
const count = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM sms_templates')).rows[0]!.n;

describe('bank message templates', () => {
  it('administrators only: other accounts get 403, no session 401; nothing written', async () => {
    await asAdmin();
    const user = await ctx.registerUser('plain.sms@example.com', testPhone());
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/admin/sms-templates'],
      ['POST', '/api/admin/sms-templates/preview', { sample: SAMPLE, amount: '1250.50' }],
      ['POST', '/api/admin/sms-templates', { sender: 'NBE', direction: 'debit', template: 'تم خصم مبلغ {amount} جنيه' }],
      ['PATCH', '/api/admin/sms-templates/1', { active: false }],
      ['DELETE', '/api/admin/sms-templates/1'],
    ];
    for (const [method, url, body] of calls) {
      expect((await ctx.request(method as 'GET', url, body, user.cookie)).status, `${method} ${url}`).toBe(403);
      expect((await ctx.request(method as 'GET', url, body, '')).status, `${method} ${url}`).toBe(401);
    }
    expect(await count()).toBe(0);
    // Reading the active ones needs a session.
    expect((await ctx.request('GET', '/api/sms-templates', undefined, '')).status).toBe(401);
  });

  it('preview: the template and what it reads, stored nowhere; a value not in the message says which', async () => {
    await asAdmin();
    const res = await ctx.post('/api/admin/sms-templates/preview', { sample: SAMPLE, amount: '1250.50', card: '4821', merchant: 'كارفور' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({
      template: 'تم خصم مبلغ {amount} جنيه من بطاقتكم رقم ****{card} لدى {merchant} في {#}/{#}/{#}. الرصيد المتاح {#} جنيه',
      reads: { amount: '1250.50', card: '4821', merchant: 'كارفور' },
    });
    expect(await count()).toBe(0);
    const bad = await ctx.post('/api/admin/sms-templates/preview', { sample: SAMPLE, amount: '99', card: '4821' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.fields)).toEqual(['amount']);
    const noCard = await ctx.post('/api/admin/sms-templates/preview', { sample: SAMPLE, amount: '1250.50', card: '1111' });
    expect(Object.keys(noCard.body.error.fields)).toEqual(['card']);
  });

  it('saved, listed, edited, removed; every account reads the active ones only; the log keeps no message', async () => {
    await asAdmin();
    const { template } = (await ctx.post('/api/admin/sms-templates/preview', { sample: SAMPLE, amount: '1250.50', card: '4821', merchant: 'كارفور' })).body.data;
    const created = await ctx.post('/api/admin/sms-templates', { sender: 'NBE', direction: 'debit', template });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ sender: 'NBE', direction: 'debit', currency: 'EGP', template, active: true });
    // The same template for the same sender twice: refused.
    expect((await ctx.post('/api/admin/sms-templates', { sender: 'nbe', direction: 'debit', template })).status).toBe(409);
    // A template must name the amount.
    expect((await ctx.post('/api/admin/sms-templates', { sender: 'NBE', direction: 'debit', template: 'تم خصم مبلغ جنيه من بطاقتكم' })).status).toBe(400);
    const credit = (await ctx.post('/api/admin/sms-templates', { sender: 'InstaPay', direction: 'credit', template: 'تم استلام {amount} جنيه عبر انستاباي' })).body.data;

    // Any signed-in account reads the active ones.
    const other = await ctx.registerUser('reader.sms@example.com', testPhone());
    const read = async () => (await ctx.request('GET', '/api/sms-templates', undefined, other.cookie)).body.data.map((t: { id: number }) => t.id).sort((a: number, b: number) => a - b);
    expect(await read()).toEqual([created.body.data.id, credit.id].sort((a, b) => a - b));
    expect((await ctx.patch(`/api/admin/sms-templates/${credit.id}`, { active: false })).body.data.active).toBe(false);
    expect(await read()).toEqual([created.body.data.id]);
    expect((await ctx.get('/api/admin/sms-templates')).body.data).toHaveLength(2);
    expect((await ctx.del(`/api/admin/sms-templates/${credit.id}`)).status).toBe(204);
    expect((await ctx.del(`/api/admin/sms-templates/${credit.id}`)).status).toBe(404);

    // Never the pasted message anywhere: not in the table, not in the log.
    const stored = JSON.stringify((await ctx.rawDb.query('SELECT * FROM sms_templates')).rows);
    const log = JSON.stringify((await ctx.rawDb.query(`SELECT detail FROM security_events WHERE kind = 'admin_sms_template_change' ORDER BY id`)).rows);
    for (const v of ['كارفور', '4821', '1,250.50', '5,000.00']) {
      expect(stored).not.toContain(v);
      expect(log).not.toContain(v);
    }
    expect(JSON.parse(log).map((r: { detail: { action: string } }) => r.detail.action)).toEqual(['create', 'create', 'update', 'delete']);
  });
});
