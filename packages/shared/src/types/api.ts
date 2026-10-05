/** Envelope shapes shared by the API and the web client. */

export interface ApiErrorBody {
  error: {
    code:
      | 'VALIDATION_ERROR'
      | 'NOT_FOUND'
      | 'BUSINESS_RULE'
      | 'CONFLICT'
      | 'INTERNAL_ERROR'
      | 'UNAUTHORIZED'
      | 'INVALID_PASSWORD'
      | 'TOO_MANY_ATTEMPTS'
      | 'FORBIDDEN'
      | 'SERVICE_UNAVAILABLE';
    /** Human-readable Arabic message. */
    message: string;
    /** Business rule code when code = BUSINESS_RULE. */
    rule?: string;
    /** Field-level messages for VALIDATION_ERROR (field path -> message). */
    fields?: Record<string, string>;
  };
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DataResponse<T> {
  data: T;
}
