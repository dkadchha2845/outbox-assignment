import { z } from 'zod';

/** A path parameter that must be a UUID, such as `/senders/:id`. */
export const idParams = z.object({ id: z.uuid() });

/** `?page=&pageSize=` for list endpoints. See docs/API_SPEC.md. */
export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type Pagination = z.infer<typeof pagination>;
