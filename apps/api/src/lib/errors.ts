import type { ApiErrorBody } from '@pfm/shared';
import { FinancialRuleError, issuesToFieldErrors } from '@pfm/shared';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

export class NotFoundError extends Error {
  override readonly name = 'NotFoundError';
}

export class ValidationError extends Error {
  override readonly name = 'ValidationError';
  constructor(readonly fields: Record<string, string>) {
    super('البيانات المدخلة غير صحيحة');
  }

  static fromIssues(issues: readonly { path: PropertyKey[]; message: string }[]): ValidationError {
    return new ValidationError(issuesToFieldErrors(issues));
  }
}

/** An error with a fixed status, code and user-facing Arabic message (auth/account flows). */
export class HttpError extends Error {
  override readonly name = 'HttpError';
  constructor(
    readonly status: number,
    readonly code: ApiErrorBody['error']['code'],
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

const UNIQUE_MESSAGES: Record<string, string> = {
  uq_expense_categories_name: 'يوجد تصنيف آخر بنفس الاسم',
  uq_wallets_name: 'توجد محفظة أخرى بنفس الاسم',
  uq_income_sources_name: 'يوجد مصدر دخل آخر بنفس الاسم',
  uq_investment_transactions_reference: 'هذا المرجع مسجل بالفعل لهذا الطلب',
  uq_investment_offerings_same: 'هذا الطرح مسجل بالفعل (نفس الشركة والنوع والتاريخ)',
  uq_investment_offerings_catalog: 'تتابع هذا الطرح بالفعل',
  uq_price_sources_name: 'يوجد مصدر آخر بنفس الاسم',
  uq_strategies_name: 'توجد استراتيجية أخرى بنفس الاسم',
  uq_price_instruments_isin: 'رقم ISIN مسجل لسهم آخر',
  uq_price_instruments_symbol_period: 'الرمز مسجل لسهم آخر بنفس تاريخ الإدراج',
  uq_investment_prices_reading: 'توجد قراءة لهذا السهم في نفس الوقت',
  uq_investment_prices_day: 'يوجد سعر آخر لهذا السهم في نفس التاريخ؛ عدّله هو أو احذفه أولاً',
};

interface PgError {
  code: string;
  constraint?: string;
  message?: string;
  detail?: string;
}

const INTERNAL_ERROR = 'حدث خطأ غير متوقع. حاول مرة أخرى بعد قليل.';
/** A signed-in request runs in one transaction that is rolled back on any failure: nothing of it was saved. */
export const INTERNAL_ERROR_MESSAGE = 'حدث خطأ غير متوقع ولم يُحفظ أي تغيير. حاول مرة أخرى بعد قليل.';

function isPgError(e: unknown): e is PgError {
  return typeof e === 'object' && e !== null && typeof (e as PgError).code === 'string' && /^[0-9A-Z]{5}$/.test((e as PgError).code);
}

/** Translate any thrown error into the API error envelope. */
export function toErrorResponse(error: unknown): { status: number; body: ApiErrorBody } {
  if (error instanceof HttpError) {
    return { status: error.status, body: { error: { code: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}) } } };
  }
  if (error instanceof ValidationError) {
    return { status: 400, body: { error: { code: 'VALIDATION_ERROR', message: error.message, fields: error.fields } } };
  }
  if (error instanceof NotFoundError) {
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: error.message } } };
  }
  if (error instanceof FinancialRuleError) {
    const field = typeof error.details?.field === 'string' ? error.details.field : undefined;
    const fields = field ? { [field]: error.message } : undefined;
    if (error.code === 'DUPLICATE' && field) {
      return { status: 409, body: { error: { code: 'CONFLICT', rule: error.code, message: error.message, fields } } };
    }
    return { status: 422, body: { error: { code: 'BUSINESS_RULE', rule: error.code, message: error.message, fields } } };
  }
  if (isPgError(error)) {
    switch (error.code) {
      case '23503': {
        // Deleting something other records still use, or pointing at something that no longer exists.
        const inUse = /still referenced/i.test(`${error.message} ${error.detail ?? ''}`);
        const message = inUse
          ? 'لا يمكن حذف هذا العنصر لأن سجلات أخرى تستخدمه — احذف تلك السجلات أو انقلها أولاً، أو أرشفه بدلاً من حذفه'
          : 'العنصر المختار لم يعد موجوداً (ربما حُذف) — حدّث الصفحة واختر عنصراً آخر';
        return { status: 422, body: { error: { code: 'BUSINESS_RULE', rule: 'INVALID_REFERENCE', message } } };
      }
      case '23505': {
        // Backstop for races: the services check names first with friendlier messages.
        const message = (error.constraint && UNIQUE_MESSAGES[error.constraint]) ?? 'القيمة مستخدمة بالفعل';
        const fields = error.constraint && UNIQUE_MESSAGES[error.constraint] ? { name: message } : undefined;
        return { status: 409, body: { error: { code: 'CONFLICT', rule: 'DUPLICATE', message, fields } } };
      }
      case '23514':
      case '22P02':
      case '22003':
      case '22021': // invalid byte sequence (e.g. NUL in text)
      case '22P05': // untranslatable character
        return { status: 400, body: { error: { code: 'VALIDATION_ERROR', message: 'البيانات المدخلة غير صحيحة' } } };
    }
  }
  const fe = error as Partial<FastifyError>;
  if (fe.statusCode === 413) {
    return { status: 413, body: { error: { code: 'VALIDATION_ERROR', message: 'حجم البيانات المرسلة أكبر من الحد المسموح' } } };
  }
  if (typeof fe.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
    return { status: fe.statusCode, body: { error: { code: 'VALIDATION_ERROR', message: 'طلب غير صالح' } } };
  }
  return { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: INTERNAL_ERROR } } };
}

export function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const { status, body } = toErrorResponse(error);
  if (status >= 500) request.log.error({ err: error }, 'Unhandled error');
  // Inside a user's request transaction (rolled back on failure) it is safe to say nothing was saved.
  if (body.error.code === 'INTERNAL_ERROR' && request.tenantTxn) body.error.message = INTERNAL_ERROR_MESSAGE;
  return reply.status(status).send(body);
}
