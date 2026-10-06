import type { Response } from 'express';
import type { ErrorDetail } from '../lib/errors.js';

/**
 * Every JSON response has one of these two shapes. See docs/API_SPEC.md.
 */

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

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ErrorDetail[];
    requestId?: string;
  };
}

interface SuccessOptions {
  status?: number;
  meta?: PaginationMeta;
}

export function sendSuccess<T>(res: Response, data: T, options: SuccessOptions = {}): void {
  const body: SuccessEnvelope<T> = { success: true, data };
  if (options.meta) body.meta = options.meta;
  res.status(options.status ?? 200).json(body);
}
