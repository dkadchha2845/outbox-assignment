import { z } from 'zod';
import { SEARCH_STATUSES } from '../../modules/search/document.js';
import { MAX_RESULT_WINDOW } from '../../modules/search/query.js';
import { pagination } from './common.js';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** `?q=&status=&senderId=&from=&to=&page=&pageSize=`. See docs/API_SPEC.md, section 8. */
export const searchQuery = pagination
  .extend({
    q: z
      .string()
      .trim()
      .max(200, 'must be at most 200 characters')
      .transform((value) => (value === '' ? undefined : value))
      .optional(),
    /** One or more statuses, separated by commas. */
    status: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.enum(SEARCH_STATUSES)).min(1).max(SEARCH_STATUSES.length))
      .transform((statuses) => [...new Set(statuses)])
      .optional(),
    senderId: z.uuid().optional(),
    from: instant.optional(),
    to: instant.optional(),
  })
  .superRefine((query, context) => {
    if (query.from && query.to && query.from > query.to) {
      context.addIssue({ code: 'custom', path: ['to'], message: 'must not be before `from`' });
    }
    if (query.page * query.pageSize > MAX_RESULT_WINDOW) {
      context.addIssue({
        code: 'custom',
        path: ['page'],
        message: `page × pageSize may not exceed ${MAX_RESULT_WINDOW.toLocaleString('en-US')}; narrow the search instead`,
      });
    }
    if (!query.q && !query.status && !query.senderId && !query.from && !query.to) {
      context.addIssue({
        code: 'custom',
        path: ['q'],
        message: 'give a search text or at least one filter',
      });
    }
  });
