import { z } from 'zod';
import { pagination } from './common.js';

export const scheduledQuery = pagination.extend({
  senderId: z.uuid().optional(),
});

export const sentQuery = pagination.extend({
  status: z.enum(['sent', 'failed']).optional(),
  senderId: z.uuid().optional(),
});
