/**
 * Settings → عملاء الذكاء الاصطناعي (MCP), a Pro feature: connect the account
 * to AI clients (Claude, ChatGPT, Cursor, VS Code…) through the app's MCP server.
 *
 * - The endpoint to add in the client, with setup steps per client.
 * - OAuth clients connect themselves (the consent page); clients that take a
 *   header use a personal access token created here — shown once.
 * - Each connection: its name, how it connected, when it was last used, when
 *   it ends, whether it may prepare records (each confirmed in the client),
 *   and a disconnect button; or disconnect every client at once.
 * - A Free account sees what the feature does and how to upgrade.
 */
import { MCP_TOKEN_DAYS, type McpConnection, type McpTokenCreated, mcpTokenCreateSchema, t } from '@pfm/shared';
import { Bot, Check, Copy, KeyRound, Link2, ShieldCheck, Sparkles, Trash2, Unplug } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatTimestamp } from '../../lib/format';
import { COPY_SUCCESS, copyText } from '../billing/checkout';
import { useEntityForm } from '../settings/useEntityForm';
import { useMcpMutations, useMcpStatus } from './hooks';

/** A value with a copy button (endpoint, token, command). */
export function CopyField({ label, value, secret = false, multiline = false }: { label: string; value: string; secret?: boolean; multiline?: boolean }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      toast.success(COPY_SUCCESS());
      setTimeout(() => setCopied(false), 1500);
    } else toast.error(t('تعذر النسخ؛ انسخه يدوياً'));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">{label}</span>
      <div className="flex items-start gap-2">
        <code
          dir="ltr"
          className={cn(
            'min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left font-mono text-xs leading-5 text-slate-800 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100',
            multiline ? 'whitespace-pre-wrap break-all' : 'truncate',
            secret && 'select-all',
          )}
        >
          {value}
        </code>
        <Button variant="secondary" size="sm" onClick={copy} aria-label={t('نسخ: {0}', [label])}>
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </Button>
      </div>
    </div>
  );
}

type ClientKey = 'claude' | 'chatgpt' | 'claude-code' | 'cursor' | 'vscode' | 'other';
/** The clients with setup steps (labels read when shown, in the current language). */
const CLIENTS: { key: ClientKey; label: () => string }[] = [
  { key: 'claude', label: () => 'Claude' },
  { key: 'chatgpt', label: () => 'ChatGPT' },
  { key: 'claude-code', label: () => 'Claude Code' },
  { key: 'cursor', label: () => 'Cursor' },
  { key: 'vscode', label: () => 'VS Code' },
  { key: 'other', label: () => t('عميل آخر') },
];

/** Clients that connect only by signing in (OAuth), never with a token in a header. */
const OAUTH_ONLY: ReadonlySet<ClientKey> = new Set(['claude', 'chatgpt']);

/** The configuration a client needs: the endpoint, and — for clients that take a header — the token. */
function configFor(client: ClientKey, endpoint: string, token: string) {
  const header = `Bearer ${token}`;
  if (client === 'claude-code') return `claude mcp add --transport http mally ${endpoint} --header "Authorization: ${header}"`;
  if (client === 'cursor') return JSON.stringify({ mcpServers: { mally: { url: endpoint, headers: { Authorization: header } } } }, null, 2);
  if (client === 'vscode') return JSON.stringify({ servers: { mally: { type: 'http', url: endpoint, headers: { Authorization: header } } } }, null, 2);
  return JSON.stringify({ url: endpoint, headers: { Authorization: header } }, null, 2);
}

function SetupSteps({ endpoint }: { endpoint: string }) {
  const [client, setClient] = useState<ClientKey>('claude');
  const steps: Record<ClientKey, string[]> = {
    claude: [
      t('في Claude (الويب أو تطبيق سطح المكتب): الإعدادات ← الموصلات (Connectors) ← «إضافة موصل مخصص».'),
      t('الصق عنوان الخادم أعلاه، ثم «اتصال».'),
      t('تُفتح صفحة الموافقة في «مالي»: راجع ما يطلبه Claude، واختر السماح بتجهيز العمليات أو لا، ثم «السماح».'),
    ],
    chatgpt: [
      t('في ChatGPT (الويب أو تطبيق سطح المكتب): الإعدادات ← التطبيقات والموصلات (Apps & Connectors) ← الإعدادات المتقدمة، وفعّل «وضع المطوّر» (Developer mode).'),
      t('ارجع إلى التطبيقات والموصلات واختر «إنشاء» (Create): اكتب الاسم «مالي»، والصق عنوان الخادم أعلاه، واختر المصادقة OAuth، ثم «إنشاء».'),
      t('تُفتح صفحة الموافقة في «مالي»: راجع ما يطلبه ChatGPT، واختر السماح بتجهيز العمليات أو لا، ثم «السماح».'),
      t('في المحادثة: من زر «+» اختر «مالي» لتفعيله. يتطلب وضع المطوّر اشتراكاً مدفوعاً في ChatGPT.'),
    ],
    'claude-code': [
      t('في الطرفية: claude mcp add --transport http mally ثم عنوان الخادم.'),
      t('اكتب /mcp داخل Claude Code واختر «مالي» لتسجيل الدخول والموافقة — أو أنشئ رمز وصول بالأسفل واستخدم الأمر الجاهز معه.'),
    ],
    cursor: [t('أنشئ رمز وصول بالأسفل.'), t('في Cursor: Settings ← MCP ← Add new MCP server، والصق الإعداد الجاهز الذي يظهر مع الرمز في ملف mcp.json.')],
    vscode: [t('أنشئ رمز وصول بالأسفل.'), t('في VS Code: الأمر «MCP: Add Server» ← HTTP، أو الصق الإعداد الجاهز في .vscode/mcp.json.')],
    other: [
      t('أي عميل يدعم MCP عبر Streamable HTTP: أضف عنوان الخادم.'),
      t('إن دعم OAuth فسيفتح صفحة الموافقة بنفسه؛ وإلا أرسل رمز وصول في الترويسة Authorization: Bearer.'),
    ],
  };
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label={t('عميل الذكاء الاصطناعي')} className="flex flex-wrap gap-1.5">
        {CLIENTS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={client === c.key}
            onClick={() => setClient(c.key)}
            className={cn(
              'min-h-9 rounded-lg border px-3 text-xs font-semibold transition-colors',
              client === c.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
            )}
          >
            {c.label()}
          </button>
        ))}
      </div>
      <ol className="flex list-decimal flex-col gap-1.5 ps-5 text-sm leading-6 text-slate-700 dark:text-slate-300">
        {steps[client].map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      {client === 'claude-code' && <CopyField label={t('الأمر')} value={`claude mcp add --transport http mally ${endpoint}`} />}
    </div>
  );
}

function CreateTokenModal({ endpoint, onClose }: { endpoint: string; onClose: () => void }) {
  const { createToken } = useMcpMutations();
  const [created, setCreated] = useState<McpTokenCreated | null>(null);
  const [client, setClient] = useState<ClientKey>('claude-code');
  const { form, set, errors, submit } = useEntityForm({ name: '', days: '90', canWrite: false });
  const onSubmit = submit(
    mcpTokenCreateSchema,
    async (data) => setCreated(await createToken.mutateAsync(data)),
    t('تم إنشاء رمز الوصول'),
    () => undefined,
    (f) => ({ name: f.name, days: Number(f.days), canWrite: f.canWrite }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={createToken.isPending}
      title={created ? t('انسخ رمز الوصول الآن') : t('رمز وصول جديد')}
      description={created ? t('يظهر الرمز هذه المرة فقط ولا يُحفظ في التطبيق. عامله ككلمة مرور ولا تشاركه.') : t('للعملاء التي تقبل ترويسة Authorization (Claude Code و Cursor و VS Code…). Claude و ChatGPT يتصلان بتسجيل الدخول دون رمز.')}
      footer={
        created ? (
          <Button onClick={onClose}>{t('تم')}</Button>
        ) : (
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={createToken.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="mcp-token-form" loading={createToken.isPending}>
              {t('إنشاء الرمز')}
            </Button>
          </>
        )
      }
    >
      {created ? (
        <div className="flex flex-col gap-4">
          <CopyField label={t('رمز الوصول')} value={created.token} secret />
          <div className="flex flex-wrap gap-1.5">
            {CLIENTS.filter((c) => !OAUTH_ONLY.has(c.key)).map((c) => (
              <button
                key={c.key}
                type="button"
                aria-pressed={client === c.key}
                onClick={() => setClient(c.key)}
                className={cn('min-h-9 rounded-lg border px-3 text-xs font-semibold', client === c.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200')}
              >
                {c.label()}
              </button>
            ))}
          </div>
          <CopyField label={client === 'claude-code' ? t('الأمر') : t('الإعداد')} value={configFor(client, endpoint, created.token)} multiline secret />
        </div>
      ) : (
        <form id="mcp-token-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <TextField label={t('اسم الاتصال')} required maxLength={100} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={t('مثال: Claude Code على اللابتوب')} />
          <SelectField label={t('الصلاحية')} value={form.days} onChange={(e) => set('days', e.target.value)} error={errors.days}>
            {MCP_TOKEN_DAYS.map((d) => (
              <option key={d} value={d}>
                {t('{0} يوماً', [d])}
              </option>
            ))}
          </SelectField>
          <WriteToggle checked={form.canWrite} onChange={(v) => set('canWrite', v)} />
        </form>
      )}
    </Modal>
  );
}

function WriteToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('السماح بتجهيز العمليات')}</span>
        <span className="block text-xs leading-5 text-slate-500">
          {t('يستطيع العميل تجهيز دخل ومصروف وتحويل وميزانية… لكن لا يُحفظ شيء إلا بعد أن تؤكده أنت في المحادثة، وبنفس قواعد التطبيق. بدونها: قراءة فقط.')}
        </span>
      </span>
    </label>
  );
}

function ConnectionRow({ c }: { c: McpConnection }) {
  const toast = useToast();
  const { setWrite, revoke } = useMcpMutations();
  const [confirm, setConfirm] = useState(false);
  const fail = (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ'));
  return (
    <li className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
          <span className="truncate">{c.name}</span>
          <Badge tone={c.kind === 'oauth' ? 'info' : 'neutral'}>{c.kind === 'oauth' ? t('تسجيل دخول (OAuth)') : t('رمز وصول')}</Badge>
          <Badge tone={c.canWrite ? 'warning' : 'success'}>{c.canWrite ? t('قراءة وتجهيز عمليات') : t('قراءة فقط')}</Badge>
        </p>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          {t('أُضيف {0}', [formatDate(c.createdAt.slice(0, 10))])} · {c.lastUsedAt ? t('آخر استخدام {0}', [formatTimestamp(c.lastUsedAt)]) : t('لم يُستخدم بعد')} · {t('ينتهي {0}', [formatDate(c.expiresAt.slice(0, 10))])}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" loading={setWrite.isPending} onClick={() => setWrite.mutate({ id: c.id, canWrite: !c.canWrite }, { onError: fail })}>
          {c.canWrite ? t('قراءة فقط') : t('السماح بتجهيز العمليات')}
        </Button>
        <Button variant="danger" size="sm" onClick={() => setConfirm(true)}>
          <Unplug className="size-4" aria-hidden />
          {t('قطع الاتصال')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        title={t('قطع اتصال «{0}»؟', [c.name])}
        message={t('يتوقف هذا العميل عن الوصول إلى حسابك فوراً. يمكنك ربطه من جديد لاحقاً.')}
        confirmLabel={t('قطع الاتصال')}
        busy={revoke.isPending}
        onCancel={() => setConfirm(false)}
        onConfirm={() => revoke.mutate(c.id, { onSuccess: () => (setConfirm(false), toast.success(t('تم قطع الاتصال'))), onError: fail })}
      />
    </li>
  );
}

export function McpSection() {
  const status = useMcpStatus();
  const toast = useToast();
  const { revokeAll } = useMcpMutations();
  const [creating, setCreating] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  if (status.isLoading) return <Skeleton className="h-64" />;
  if (status.isError || !status.data) return <p className="text-sm text-rose-600">{status.error instanceof ApiError ? status.error.message : t('تعذر التحميل')}</p>;
  const { pro, endpoint, connections } = status.data;

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader
          icon={<Bot className="size-4" aria-hidden />}
          title={t('عملاء الذكاء الاصطناعي (MCP)')}
          subtitle={t('اربط حسابك بـ Claude وغيره من عملاء MCP ليقرأ أرقامك ويساعدك في تسجيل عملياتك — بأمان وبموافقتك.')}
          actions={pro ? <Badge tone={connections.length ? 'success' : 'neutral'}>{connections.length ? t('{0} متصل', [connections.length]) : t('غير متصل')}</Badge> : <Badge tone="brand">Pro</Badge>}
        />
        <div className="flex flex-col gap-4 p-5">
          {!pro && (
            <div className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-brand-50/70 p-4 dark:border-brand-500/30 dark:bg-brand-500/10">
              <p className="flex items-start gap-2 text-sm font-semibold text-brand-800 dark:text-brand-200">
                <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
                {t('خادم MCP ميزة لمشتركي Pro.')}
              </p>
              <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5 text-slate-700 dark:text-slate-300">
                <li>{t('مجاني: المساعد الذكي داخل التطبيق.')}</li>
                <li>{t('Pro: ربط حسابك بـ Claude و ChatGPT و Cursor و VS Code وغيرها — قراءة محافظك وعملياتك وتقاريرك وميزانياتك واستثماراتك، وتجهيز عمليات تؤكدها أنت.')}</li>
              </ul>
              <Link to="/subscription" className={buttonClass('primary', 'sm', 'self-start')}>
                {t('الترقية إلى Pro')}
              </Link>
              {connections.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{t('اتصالاتك السابقة متوقفة حتى تجدد اشتراك Pro.')}</p>}
            </div>
          )}
          <CopyField label={t('عنوان خادم MCP')} value={endpoint} />
          <p className="flex items-start gap-2 text-xs leading-5 text-slate-500">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
            {t('كل اتصال يصل إلى حسابك أنت فقط. القراءة متاحة دائماً؛ وتجهيز العمليات اختياري لكل اتصال، ولا يُحفظ شيء قبل تأكيدك. يمكنك قطع أي اتصال في أي وقت، وتغيير كلمة المرور يقطعها كلها.')}
          </p>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<Link2 className="size-4" aria-hidden />} title={t('طريقة الربط')} />
        <div className="p-5">
          <SetupSteps endpoint={endpoint} />
        </div>
      </Card>

      <Card>
        <CardHeader
          icon={<KeyRound className="size-4" aria-hidden />}
          title={t('العملاء المتصلون')}
          subtitle={t('الاتصالات بتسجيل الدخول ورموز الوصول. لا تُعرض الرموز بعد إنشائها.')}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setCreating(true)} disabled={!pro}>
                <KeyRound className="size-4" aria-hidden />
                {t('رمز وصول جديد')}
              </Button>
              {connections.length > 1 && (
                <Button size="sm" variant="secondary" onClick={() => setConfirmAll(true)}>
                  <Trash2 className="size-4" aria-hidden />
                  {t('قطع الكل')}
                </Button>
              )}
            </div>
          }
        />
        <div className="px-5">
          {connections.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">{t('لا يوجد عميل متصل بحسابك.')}</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {connections.map((c) => (
                <ConnectionRow key={c.id} c={c} />
              ))}
            </ul>
          )}
        </div>
      </Card>

      {creating && <CreateTokenModal endpoint={endpoint} onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={confirmAll}
        title={t('قطع اتصال كل العملاء؟')}
        message={t('يتوقف كل عميل ذكاء اصطناعي متصل بحسابك عن الوصول فوراً.')}
        confirmLabel={t('قطع الكل')}
        busy={revokeAll.isPending}
        onCancel={() => setConfirmAll(false)}
        onConfirm={() => revokeAll.mutate(undefined, { onSuccess: () => (setConfirmAll(false), toast.success(t('تم قطع كل الاتصالات'))) })}
      />
    </div>
  );
}
