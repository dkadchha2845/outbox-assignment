/**
 * The shapes the API speaks. See docs/API_SPEC.md. These mirror the backend's
 * types by hand: the two workspaces share a contract, not code.
 */

/** `meta` of a list response. */
export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
}

/** One thing wrong with a request, for example `{ path: 'body.hourlyLimit', message: '...' }`. */
export interface ErrorDetail {
  path: string;
  message: string;
}

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ErrorDetail[];
    requestId?: string;
  };
}

/** `GET /api/auth/me`. */
export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}
