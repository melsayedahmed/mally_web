import {
  RECURRING_FREQUENCIES,
  RECURRING_KIND_LABELS,
  RECURRING_LIMITS,
  type RecurringFrequency,
  type RecurringItem,
  type RecurringKind,
  frequencyLabel,
  isValidIsoDate,
  recurringCreateSchema,
  recurringUpdateSchema,
  today,
  upcomingDates,
} from "@pfm/shared";
import { CalendarClock } from "lucide-react";
import { Button } from "../../components/ui/Button";
import {
  MoneyField,
  SelectField,
  TextAreaField,
  TextField,
} from "../../components/ui/Field";
import { Modal } from "../../components/ui/Modal";
import { cn } from "../../lib/cn";
import { formatDate } from "../../lib/format";
import { useMasterList } from "../settings/hooks";
import { optionLabel, selectableOptions } from "../settings/options";
import { useEntityForm } from "../settings/useEntityForm";
import { useRecurringMutations } from "./hooks";

const FREQUENCY_NAMES: Record<RecurringFrequency, string> = {
  daily: "يومي",
  weekly: "أسبوعي",
  monthly: "شهري",
  quarterly: "ربع سنوي",
  yearly: "سنوي",
};
type EndMode = "never" | "date" | "count";

export function RecurringFormModal({
  item,
  onClose,
}: {
  item?: RecurringItem;
  onClose: () => void;
}) {
  const wallets = useMasterList("wallets");
  const categories = useMasterList("categories");
  const sources = useMasterList("income-sources");
  const { create, update } = useRecurringMutations();
  const { form, set, errors, submit } = useEntityForm({
    kind: (item?.kind ?? "expense") as RecurringKind,
    name: item?.name ?? "",
    amount: item?.amount ?? "",
    walletId: item ? String(item.walletId) : "",
    toWalletId: item?.toWalletId ? String(item.toWalletId) : "",
    categoryId: item?.categoryId ? String(item.categoryId) : "",
    incomeSourceId: item?.incomeSourceId ? String(item.incomeSourceId) : "",
    frequency: (item?.frequency ?? "monthly") as RecurringFrequency,
    interval: String(item?.interval ?? 1),
    startDate: item?.startDate ?? today(),
    endMode: (item?.endDate
      ? "date"
      : item?.maxOccurrences
        ? "count"
        : "never") as EndMode,
    endDate: item?.endDate ?? "",
    maxOccurrences: item?.maxOccurrences ? String(item.maxOccurrences) : "",
    autoCreate: item?.autoCreate ?? true,
    notes: item?.notes ?? "",
  });
  const busy = create.isPending || update.isPending;
  const id = (v: string) => (v ? Number(v) : undefined);

  const prepare = (f: typeof form) => {
    const schedule = {
      frequency: f.frequency,
      interval: Number(f.interval) || 0,
      endDate: f.endMode === "date" ? f.endDate : null,
      maxOccurrences:
        f.endMode === "count" ? Number(f.maxOccurrences) || 0 : null,
      autoCreate: f.autoCreate,
    };
    const refs =
      f.kind === "transfer"
        ? { walletId: id(f.walletId), toWalletId: id(f.toWalletId) }
        : f.kind === "expense"
          ? { walletId: id(f.walletId), categoryId: id(f.categoryId) }
          : { walletId: id(f.walletId), incomeSourceId: id(f.incomeSourceId) };
    if (item) {
      // The start date only matters when the schedule itself changes.
      const scheduleChanged =
        f.frequency !== item.frequency ||
        Number(f.interval) !== item.interval ||
        f.startDate !== item.startDate;
      return {
        name: f.name,
        amount: f.amount,
        notes: f.notes,
        ...refs,
        ...schedule,
        ...(scheduleChanged ? { startDate: f.startDate } : {}),
      };
    }
    return {
      kind: f.kind,
      name: f.name,
      amount: f.amount,
      notes: f.notes,
      ...refs,
      ...schedule,
      startDate: f.startDate,
    };
  };
  const onSubmit = item
    ? submit(
        recurringUpdateSchema,
        (data) => update.mutateAsync({ id: item.id, patch: data }),
        "تم حفظ التعديلات",
        onClose,
        prepare,
      )
    : submit(
        recurringCreateSchema,
        (data) => create.mutateAsync(data),
        "تمت إضافة المعاملة المتكررة",
        onClose,
        prepare,
      );

  const walletOptions = selectableOptions(
    wallets.data,
    item?.walletId,
    item?.toWalletId ?? undefined,
  );
  const interval = Number(form.interval);
  const preview =
    isValidIsoDate(form.startDate) &&
    Number.isInteger(interval) &&
    interval >= 1 &&
    interval <= RECURRING_LIMITS.maxInterval
      ? upcomingDates(
          {
            startDate: form.startDate,
            frequency: form.frequency,
            interval,
            endDate:
              form.endMode === "date" && isValidIsoDate(form.endDate)
                ? form.endDate
                : null,
            maxOccurrences:
              form.endMode === "count" && Number(form.maxOccurrences) > 0
                ? Number(form.maxOccurrences)
                : null,
          },
          0,
          4,
        )
      : [];

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={item ? "تعديل المعاملة المتكررة" : "معاملة متكررة جديدة"}
      description="تُسجَّل تلقائياً في مواعيدها (أو تذكّرك لتؤكدها) — مثل المرتب والإيجار والاشتراكات."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button type="submit" form="recurring-form" loading={busy}>
            {item ? "حفظ التعديلات" : "إضافة"}
          </Button>
        </>
      }
    >
      <form
        id="recurring-form"
        noValidate
        onSubmit={onSubmit}
        className="flex flex-col gap-4"
      >
        <div
          role="radiogroup"
          aria-label="النوع"
          className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800"
        >
          {(["expense", "income", "transfer"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={form.kind === k}
              disabled={!!item}
              onClick={() => set("kind", k)}
              className={cn(
                "h-9 rounded-lg text-sm font-semibold transition-colors disabled:cursor-not-allowed",
                form.kind === k
                  ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                  : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200",
              )}
            >
              {RECURRING_KIND_LABELS[k]}
            </button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="الاسم"
            required
            maxLength={100}
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
            error={errors.name}
            placeholder="مثال: إيجار الشقة"
          />
          <MoneyField
            label="المبلغ"
            required
            value={form.amount}
            onChange={(e) => set("amount", e.target.value)}
            error={errors.amount}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label={
              form.kind === "transfer"
                ? "من محفظة"
                : form.kind === "income"
                  ? "إلى محفظة"
                  : "من محفظة"
            }
            required
            value={form.walletId}
            onChange={(e) => set("walletId", e.target.value)}
            error={errors.walletId}
          >
            <option value="">اختر المحفظة…</option>
            {walletOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
          {form.kind === "transfer" && (
            <SelectField
              label="إلى محفظة"
              required
              value={form.toWalletId}
              onChange={(e) => set("toWalletId", e.target.value)}
              error={errors.toWalletId}
            >
              <option value="">اختر المحفظة…</option>
              {walletOptions
                .filter((o) => String(o.id) !== form.walletId)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {optionLabel(o)}
                  </option>
                ))}
            </SelectField>
          )}
          {form.kind === "expense" && (
            <SelectField
              label="التصنيف"
              required
              value={form.categoryId}
              onChange={(e) => set("categoryId", e.target.value)}
              error={errors.categoryId}
            >
              <option value="">اختر التصنيف…</option>
              {selectableOptions(
                categories.data,
                item?.categoryId ?? undefined,
              ).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
          )}
          {form.kind === "income" && (
            <SelectField
              label="مصدر الدخل"
              required
              value={form.incomeSourceId}
              onChange={(e) => set("incomeSourceId", e.target.value)}
              error={errors.incomeSourceId}
            >
              <option value="">اختر المصدر…</option>
              {selectableOptions(
                sources.data,
                item?.incomeSourceId ?? undefined,
              ).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
          )}
        </div>

        <fieldset className="flex flex-col gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
          <legend className="px-1 text-sm font-semibold text-slate-700 dark:text-slate-200">
            الموعد
          </legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="التكرار"
              value={form.frequency}
              onChange={(e) =>
                set("frequency", e.target.value as RecurringFrequency)
              }
              error={errors.frequency}
            >
              {RECURRING_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_NAMES[f]}
                </option>
              ))}
            </SelectField>
            <TextField
              label="كل"
              type="number"
              inputMode="numeric"
              min={1}
              max={RECURRING_LIMITS.maxInterval}
              value={form.interval}
              onChange={(e) => set("interval", e.target.value)}
              error={errors.interval}
              hint={
                Number(form.interval) > 0
                  ? frequencyLabel(form.frequency, Number(form.interval))
                  : undefined
              }
            />
          </div>
          <TextField
            label={item ? "تاريخ البداية" : "أول موعد"}
            type="date"
            required
            min={today()}
            value={form.startDate}
            onChange={(e) => set("startDate", e.target.value)}
            error={errors.startDate}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="الانتهاء"
              value={form.endMode}
              onChange={(e) => set("endMode", e.target.value as EndMode)}
            >
              <option value="never">بدون تاريخ انتهاء</option>
              <option value="date">في تاريخ محدد</option>
              <option value="count">بعد عدد مرات</option>
            </SelectField>
            {form.endMode === "date" && (
              <TextField
                label="تاريخ الانتهاء"
                type="date"
                required
                min={form.startDate}
                value={form.endDate}
                onChange={(e) => set("endDate", e.target.value)}
                error={errors.endDate}
              />
            )}
            {form.endMode === "count" && (
              <TextField
                label="عدد المرات"
                type="number"
                inputMode="numeric"
                min={1}
                max={RECURRING_LIMITS.maxOccurrences}
                required
                value={form.maxOccurrences}
                onChange={(e) => set("maxOccurrences", e.target.value)}
                error={errors.maxOccurrences}
              />
            )}
          </div>
          {preview.length > 0 && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <CalendarClock className="size-3.5 text-brand-600" aria-hidden />
              المواعيد القادمة:
              {preview.map((d) => (
                <span
                  key={d}
                  className="num rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {formatDate(d)}
                </span>
              ))}
            </p>
          )}
          {form.frequency !== "daily" &&
            form.frequency !== "weekly" &&
            Number(form.startDate.slice(8)) > 28 && (
              <p className="text-xs leading-5 text-slate-500">
                في الشهور الأقصر تُسجَّل في آخر يوم من الشهر، ثم تعود لليوم{" "}
                {Number(form.startDate.slice(8))} في الشهور التالية.
              </p>
            )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">
            عند حلول الموعد
          </legend>
          {[
            {
              value: true,
              title: "سجّلها تلقائياً",
              text: "تُضاف العملية في موعدها وتصلك رسالة بذلك.",
            },
            {
              value: false,
              title: "ذكّرني لأؤكدها",
              text: "تصلك رسالة، ولا تُسجَّل إلا بعد تأكيدك (مفيد للمبالغ المتغيرة).",
            },
          ].map((o) => (
            <label
              key={String(o.value)}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm",
                form.autoCreate === o.value
                  ? "border-brand-500 bg-brand-50/60 dark:border-brand-500/60 dark:bg-brand-500/10"
                  : "border-slate-200 dark:border-slate-700",
              )}
            >
              <input
                type="radio"
                name="autoCreate"
                className="mt-1 accent-brand-600"
                checked={form.autoCreate === o.value}
                onChange={() => set("autoCreate", o.value)}
              />
              <span>
                <span className="block font-semibold text-slate-800 dark:text-slate-100">
                  {o.title}
                </span>
                <span className="text-xs text-slate-500">{o.text}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <TextAreaField
          label="ملاحظات"
          value={form.notes}
          onChange={(e) => set("notes", e.target.value)}
          error={errors.notes}
        />
      </form>
    </Modal>
  );
}
