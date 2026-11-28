/**
 * Row mapping: database snake_case rows -> API camelCase DTOs.
 * NUMERIC and DATE columns already arrive as exact strings (see db/client.ts);
 * TIMESTAMPTZ arrives as Date and is serialised to ISO-8601.
 */
const toCamel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
/** Column names come from code (a small, fixed set): each is converted once, not once per row (the same result). */
const camelOf = new Map<string, string>();
const camel = (key: string) => {
  let name = camelOf.get(key);
  if (name === undefined) {
    name = toCamel(key);
    if (camelOf.size < 5000) camelOf.set(key, name);
  }
  return name;
};

export function mapRow<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[camel(key)] = value instanceof Date ? value.toISOString() : value;
  }
  return out as T;
}

export function mapRows<T>(rows: Record<string, unknown>[]): T[] {
  return rows.map((r) => mapRow<T>(r));
}

/**
 * Build a parameterised INSERT from a camelCase object.
 * Column names come from code, never from user input.
 */
export function buildInsert(table: string, values: Record<string, unknown>): { sql: string; params: unknown[] } {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const cols = entries.map(([k]) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
  const placeholders = entries.map((_, i) => `$${i + 1}`);
  return {
    sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
    params: entries.map(([, v]) => v),
  };
}

/** Build a parameterised UPDATE … WHERE id = $n from a camelCase patch. Returns null when nothing to update. */
export function buildUpdate(
  table: string,
  id: number,
  patch: Record<string, unknown>,
): { sql: string; params: unknown[] } | null {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;
  const sets = entries.map(([k], i) => `${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} = $${i + 1}`);
  return {
    sql: `UPDATE ${table} SET ${sets.join(', ')} WHERE id = $${entries.length + 1} RETURNING *`,
    params: [...entries.map(([, v]) => v), id],
  };
}

/**
 * ILIKE "contains" pattern for user search text. %, _ and \ are escaped so
 * they match literally (backslash is PostgreSQL's default LIKE escape).
 */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
