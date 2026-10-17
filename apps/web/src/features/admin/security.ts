import type { SecurityEventItem } from '@pfm/shared';
import type { BadgeTone } from '../../components/ui/Card';

/** Security-log kinds (the security page, the system page's 24-hour counts and the overview's admin actions). */
export const KINDS: Record<string, { label: string; tone: BadgeTone }> = {
  login_succeeded: { label: 'تسجيل دخول', tone: 'success' },
  login_failed: { label: 'دخول فاشل', tone: 'warning' },
  logout: { label: 'تسجيل خروج', tone: 'neutral' },
  registered: { label: 'حساب جديد', tone: 'info' },
  password_changed: { label: 'تغيير كلمة المرور', tone: 'info' },
  password_reset_requested: { label: 'طلب استعادة كلمة المرور', tone: 'neutral' },
  password_reset_completed: { label: 'استعادة كلمة المرور', tone: 'info' },
  email_verification_sent: { label: 'إرسال رابط تأكيد البريد', tone: 'neutral' },
  email_verified: { label: 'تأكيد البريد', tone: 'success' },
  session_revoked: { label: 'إنهاء جلسة', tone: 'neutral' },
  other_sessions_revoked: { label: 'إنهاء الجلسات الأخرى', tone: 'neutral' },
  account_deleted: { label: 'حذف حساب', tone: 'danger' },
  account_delete_failed: { label: 'محاولة حذف حساب فاشلة', tone: 'warning' },
  rate_limited: { label: 'تجاوز حد المحاولات', tone: 'danger' },
  request_rejected: { label: 'طلب مرفوض', tone: 'danger' },
  admin_user_viewed: { label: 'مدير عرض حساباً', tone: 'brand' },
  admin_announcement: { label: 'إعلان من الإدارة', tone: 'brand' },
  admin_market_change: { label: 'تعديل بيانات البورصة', tone: 'brand' },
  admin_user_suspended: { label: 'إيقاف حساب', tone: 'danger' },
  admin_user_reactivated: { label: 'إعادة تفعيل حساب', tone: 'success' },
};

const DETAIL_LABELS: Record<string, string> = {
  device: 'الجهاز',
  location: 'المكان',
  revoked: 'جلسات منتهية',
  role: 'الدور',
  bucket: 'الحد',
  reason: 'السبب',
  method: 'الطلب',
  route: 'المسار',
  targetUserId: 'الحساب',
  kind: 'النوع',
  sessionId: 'رقم الجلسة',
  otherSessionsRevoked: 'إنهاء الجلسات الأخرى',
  sessionsRevoked: 'الجلسات المنتهية',
  sessionsEnded: 'الجلسات المنتهية',
};

/** Short, non-secret context (device, bucket, reason…). */
export function detailText(d: Record<string, unknown>): string {
  return Object.entries(d)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${DETAIL_LABELS[k] ?? k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

const MARKET_ENTITY: Record<string, string> = { settings: 'إعدادات المزامنة', sync: 'مزامنة الأسعار', exchange: 'بورصة', security: 'ورقة مالية', offering: 'طرح' };
const MARKET_ACTION: Record<string, string> = { create: 'أضاف', update: 'عدّل', archive: 'أرشف', restore: 'استعاد', publish: 'نشر', phase: 'غيّر مرحلة', run: 'شغّل' };

/** What an administrator did, in words, and the account it concerned (for a link). Never amounts. */
export function adminActionText(e: SecurityEventItem): { text: string; targetUserId: number | null } {
  const d = e.detail;
  const target = typeof d.targetUserId === 'number' ? d.targetUserId : null;
  switch (e.kind) {
    case 'admin_user_suspended':
      return { text: 'أوقف حساباً', targetUserId: target };
    case 'admin_user_reactivated':
      return { text: 'أعاد تفعيل حساب', targetUserId: target };
    case 'admin_announcement':
      return { text: d.email ? 'أرسل إعلاناً (وبالبريد)' : 'أرسل إعلاناً', targetUserId: null };
    case 'admin_market_change': {
      const action = MARKET_ACTION[String(d.action)] ?? 'عدّل';
      const entity = MARKET_ENTITY[String(d.entity)] ?? 'بيانات البورصة';
      const ref = typeof d.symbol === 'string' ? ` ${d.symbol}` : typeof d.code === 'string' ? ` ${d.code}` : '';
      return { text: `${action} ${entity}${ref}`, targetUserId: null };
    }
    default:
      return { text: KINDS[e.kind]?.label ?? e.kind, targetUserId: target };
  }
}
