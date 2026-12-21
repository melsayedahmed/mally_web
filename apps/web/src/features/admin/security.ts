import { SUPPORT_ACTIONS, type SecurityEventItem, type SupportAction } from '@pfm/shared';
import type { BadgeTone } from '../../components/ui/Card';
import { t } from '@pfm/shared';

/** Security-log kinds (the security page, the system page's 24-hour counts and the overview's admin actions). */
export const KINDS: Record<string, { label: string; tone: BadgeTone }> = {
  login_succeeded: { label: t('تسجيل دخول'), tone: 'success' },
  login_failed: { label: t('دخول فاشل'), tone: 'warning' },
  logout: { label: t('تسجيل خروج'), tone: 'neutral' },
  registered: { label: t('حساب جديد'), tone: 'info' },
  password_changed: { label: t('تغيير كلمة المرور'), tone: 'info' },
  password_reset_requested: { label: t('طلب استعادة كلمة المرور'), tone: 'neutral' },
  password_reset_completed: { label: t('استعادة كلمة المرور'), tone: 'info' },
  email_verification_sent: { label: t('إرسال رابط تأكيد البريد'), tone: 'neutral' },
  email_verification_failed: { label: t('تعذر إرسال رابط تأكيد البريد'), tone: 'warning' },
  email_verified: { label: t('تأكيد البريد'), tone: 'success' },
  session_revoked: { label: t('إنهاء جلسة'), tone: 'neutral' },
  other_sessions_revoked: { label: t('إنهاء الجلسات الأخرى'), tone: 'neutral' },
  mcp_client_registered: { label: t('تسجيل عميل ذكاء اصطناعي (MCP)'), tone: 'neutral' },
  mcp_connected: { label: t('ربط عميل ذكاء اصطناعي (MCP)'), tone: 'info' },
  mcp_token_created: { label: t('إنشاء رمز وصول MCP'), tone: 'info' },
  mcp_permission_changed: { label: t('تغيير صلاحية اتصال MCP'), tone: 'neutral' },
  mcp_revoked: { label: t('إلغاء اتصال MCP'), tone: 'neutral' },
  mcp_auth_failed: { label: t('رفض اتصال MCP'), tone: 'warning' },
  mcp_pro_required: { label: t('اتصال MCP بدون اشتراك Pro'), tone: 'warning' },
  mcp_write: { label: t('عملية من عميل MCP'), tone: 'info' },
  account_deleted: { label: t('حذف حساب'), tone: 'danger' },
  account_delete_failed: { label: t('محاولة حذف حساب فاشلة'), tone: 'warning' },
  rate_limited: { label: t('تجاوز حد المحاولات'), tone: 'danger' },
  request_rejected: { label: t('طلب مرفوض'), tone: 'danger' },
  admin_user_viewed: { label: t('مدير عرض حساباً'), tone: 'brand' },
  admin_announcement: { label: t('إعلان من الإدارة'), tone: 'brand' },
  admin_update: { label: t('آخر التحديثات'), tone: 'brand' },
  admin_market_change: { label: t('تعديل بيانات البورصة'), tone: 'brand' },
  admin_sms_template_change: { label: t('تعديل قوالب رسائل البنك'), tone: 'brand' },
  admin_app_banner_change: { label: t('تعديل بانر الأبلكيشن'), tone: 'brand' },
  admin_monitoring_change: { label: t('تعديل حدود التنبيه'), tone: 'brand' },
  admin_user_suspended: { label: t('إيقاف حساب'), tone: 'danger' },
  admin_user_reactivated: { label: t('إعادة تفعيل حساب'), tone: 'success' },
  admin_support_viewed: { label: t('مدير عرض بيانات حساب (الدعم الفني)'), tone: 'brand' },
  admin_support_change: { label: t('إجراء دعم فني على حساب'), tone: 'warning' },
};

const DETAIL_LABELS: Record<string, string> = {
  device: t('الجهاز'),
  location: t('المكان'),
  revoked: t('جلسات منتهية'),
  role: t('الدور'),
  bucket: t('الحد'),
  reason: t('السبب'),
  method: t('الطلب'),
  route: t('المسار'),
  targetUserId: t('الحساب'),
  kind: 'النوع',
  sessionId: t('رقم الجلسة'),
  otherSessionsRevoked: t('إنهاء الجلسات الأخرى'),
  sessionsRevoked: t('الجلسات المنتهية'),
  sessionsEnded: t('الجلسات المنتهية'),
  section: t('القسم'),
  action: t('الإجراء'),
  entity: t('نوع السجل'),
  entityId: t('رقم السجل'),
  auditId: t('رقم سجل الإدارة'),
};

/** Short, non-secret context (device, bucket, reason…). */
export function detailText(d: Record<string, unknown>): string {
  return Object.entries(d)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${DETAIL_LABELS[k] ?? k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

const MARKET_ENTITY: Record<string, string> = { settings: t('إعدادات المزامنة'), sync: t('مزامنة الأسعار'), exchange: t('بورصة'), security: t('ورقة مالية'), offering: t('طرح') };
const MARKET_ACTION: Record<string, string> = { create: t('أضاف'), update: t('عدّل'), archive: t('أرشف'), restore: t('استعاد'), publish: t('نشر'), phase: t('غيّر مرحلة'), run: t('شغّل') };

/** What an administrator did, in words, and the account it concerned (for a link). Never amounts. */
export function adminActionText(e: SecurityEventItem): { text: string; targetUserId: number | null } {
  const d = e.detail;
  const target = typeof d.targetUserId === 'number' ? d.targetUserId : null;
  switch (e.kind) {
    case 'admin_user_suspended':
      return { text: t('أوقف حساباً'), targetUserId: target };
    case 'admin_user_reactivated':
      return { text: t('أعاد تفعيل حساب'), targetUserId: target };
    case 'admin_support_change': {
      const action = SUPPORT_ACTIONS[String(d.action) as SupportAction];
      return { text: action ? t('دعم فني: {0}', [t(action.label)]) : t('إجراء دعم فني على حساب'), targetUserId: target };
    }
    case 'admin_announcement':
      return { text: d.email ? t('أرسل إعلاناً (وبالبريد)') : t('أرسل إعلاناً'), targetUserId: null };
    case 'admin_update': {
      const action = { created_draft: t('أنشأ مسودة تحديث'), created_published: t('نشر تحديثاً جديداً'), edited: t('عدّل تحديثاً'), published: t('نشر تحديثاً'), unpublished: t('أعاد تحديثاً إلى مسودة'), deleted: t('حذف مسودة تحديث') }[String(d.action)];
      return { text: action ?? t('آخر التحديثات'), targetUserId: null };
    }
    case 'admin_market_change': {
      const action = MARKET_ACTION[String(d.action)] ?? t('عدّل');
      const entity = MARKET_ENTITY[String(d.entity)] ?? t('بيانات البورصة');
      const ref = typeof d.symbol === 'string' ? ` ${d.symbol}` : typeof d.code === 'string' ? ` ${d.code}` : '';
      return { text: `${action} ${entity}${ref}`, targetUserId: null };
    }
    case 'admin_sms_template_change': {
      const action = { create: t('أضاف قالب رسائل'), update: t('عدّل قالب رسائل'), delete: t('حذف قالب رسائل') }[String(d.action)] ?? t('تعديل قوالب رسائل البنك');
      return { text: typeof d.sender === 'string' ? `${action} ${d.sender}` : action, targetUserId: null };
    }
    case 'admin_app_banner_change': {
      const action = { create: t('أضاف بانر'), update: t('عدّل بانر'), delete: t('حذف بانر') }[String(d.action)] ?? t('تعديل بانر الأبلكيشن');
      return { text: typeof d.title === 'string' ? `${action} «${d.title}»` : action, targetUserId: null };
    }
    default:
      return { text: KINDS[e.kind]?.label ?? e.kind, targetUserId: target };
  }
}
