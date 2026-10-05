import type { z } from 'zod';
import { ValidationError } from './errors';

/** Validate untrusted input with a shared schema; throws ValidationError (HTTP 400) on failure. */
export function validate<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) throw ValidationError.fromIssues(result.error.issues);
  return result.data;
}
