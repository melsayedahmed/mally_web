/**
 * Bank message templates (P2): a pasted message and its values become a template — the values as {amount} / {card} /
 * {merchant}, every other number {#}, the bank's words kept — and the template reads other messages written the same
 * way, whatever their numbers, digits or spacing. The message itself is never part of the template. Every message
 * here is invented. The same cases are in the Flutter app's sms_templates_test.dart.
 */
import { describe, expect, it } from 'vitest';
import { buildSmsTemplate, compileSmsTemplate, matchSmsTemplate, normalizeSms, readWithTemplates, smsTemplateCreateSchema } from '../src/sms-templates';

const NBE = 'تم خصم مبلغ 1,250.50 جنيه من بطاقتكم رقم ****4821 لدى كارفور في 08/12/2026 الساعة 14:05. الرصيد المتاح 5,000.00 جنيه';

describe('teaching a template', () => {
  it('the values become their names, every other number any number, the words stay', () => {
    const r = buildSmsTemplate(NBE, { amount: '1250.50', card: '4821', merchant: 'كارفور' });
    expect(r).toEqual({ template: 'تم خصم مبلغ {amount} جنيه من بطاقتكم رقم ****{card} لدى {merchant} في {#}/{#}/{#} الساعة {#}:{#}. الرصيد المتاح {#} جنيه' });
    // Nothing of the message's own values is left in it.
    const tpl = (r as { template: string }).template;
    for (const v of ['1,250.50', '4821', 'كارفور', '5,000.00', '2026']) expect(tpl).not.toContain(v);
  });

  it('says what it could not find; a message too short is no template', () => {
    expect(buildSmsTemplate(NBE, { amount: '99' })).toEqual({ problem: 'amount_not_found' });
    expect(buildSmsTemplate(NBE, { amount: '1250.50', card: '1111' })).toEqual({ problem: 'card_not_found' });
    expect(buildSmsTemplate(NBE, { amount: '1250.50', merchant: 'سبينيس' })).toEqual({ problem: 'merchant_not_found' });
    expect(buildSmsTemplate('EGP 50', { amount: '50' })).toEqual({ problem: 'too_short' });
  });

  it('a template must name the amount', () => {
    expect(smsTemplateCreateSchema.safeParse({ sender: 'NBE', direction: 'debit', template: 'تم خصم مبلغ جنيه من بطاقتكم' }).success).toBe(false);
    expect(smsTemplateCreateSchema.parse({ sender: 'NBE', direction: 'debit', template: 'تم خصم مبلغ {amount} جنيه' })).toMatchObject({ currency: 'EGP', active: true });
  });
});

describe('reading by a template', () => {
  const tpl = (buildSmsTemplate(NBE, { amount: '1250.50', card: '4821', merchant: 'كارفور' }) as { template: string }).template;

  it('another message written the same way, whatever its numbers, digits and spacing', () => {
    expect(matchSmsTemplate(tpl, 'تم خصم مبلغ 75 جنيه من بطاقتكم رقم ****1234 لدى صيدلية الحي في 9/1/2027 الساعة 9:30. الرصيد المتاح 120.5 جنيه')).toEqual({ amount: '75', card: '1234', merchant: 'صيدلية الحي' });
    expect(matchSmsTemplate(tpl, 'تم  خصم مبلغ ١٢٠٫٥٠ جنيه من بطاقتكم رقم ****٤٨٢١ لدى اوبر في ٠١/٠١/٢٠٢٧ الساعة ١٠:٠٠.  الرصيد المتاح ١٬٠٠٠ جنيه')).toEqual({ amount: '120.50', card: '4821', merchant: 'اوبر' });
  });

  it('never a message written another way', () => {
    expect(matchSmsTemplate(tpl, 'تم إيداع مبلغ 75 جنيه في حسابكم')).toBeNull();
    expect(matchSmsTemplate(tpl, 'كود التحقق 123456')).toBeNull();
  });

  it('English, the shop last, and the first matching template of the message’s sender', () => {
    const cib = (buildSmsTemplate('Your card ending 1234 was charged EGP 320.00 at UBER TRIP', { amount: '320', card: '1234', merchant: 'UBER TRIP' }) as { template: string }).template;
    expect(cib).toBe('Your card ending {card} was charged EGP {amount} at {merchant}');
    expect(matchSmsTemplate(cib, 'your card ending 9999 was charged EGP 1,000 at TALABAT EGYPT')).toEqual({ amount: '1000', card: '9999', merchant: 'TALABAT EGYPT' });
    const templates = [
      { id: 1, sender: 'CIB', direction: 'debit' as const, currency: 'EGP' as const, template: cib, active: true },
      { id: 2, sender: 'NBE', direction: 'debit' as const, currency: 'EGP' as const, template: tpl, active: false },
    ];
    expect(readWithTemplates(templates, 'Your card ending 9999 was charged EGP 5 at X', 'C.I.B')).toMatchObject({ templateId: 1, direction: 'debit', amount: '5', card: '9999', merchant: 'X' });
    // An inactive template reads nothing.
    expect(readWithTemplates(templates, 'تم خصم مبلغ 75 جنيه من بطاقتكم رقم ****1234 لدى صيدلية في 9/1/2027 الساعة 9:30. الرصيد المتاح 120.5 جنيه', 'NBE')).toBeNull();
  });

  it('normalises Arabic digits, marks and spaces; a pattern is case-insensitive', () => {
    expect(normalizeSms(' ١٬٢٥٠٫٥٠   جنيه ')).toBe('1,250.50 جنيه');
    expect(compileSmsTemplate('Paid {amount} EGP').test('PAID 5 egp')).toBe(true);
  });
});
