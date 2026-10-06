import { z } from 'zod';
import { MAX_DISPLAY_NAME_LENGTH } from '../../modules/senders/sender.service.js';

const displayName = z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH);
// Upper bounds here only keep the numbers sane. The real bounds depend on the
// system configuration and are checked in the service, which names them.
const hourlyLimit = z.number().int().min(1).max(1_000_000);
const minDelayMs = z.number().int().min(0).max(3_600_000);

export const createSenderBody = z.strictObject({
  displayName,
  hourlyLimit: hourlyLimit.optional(),
  minDelayMs: minDelayMs.optional(),
});

export const updateSenderBody = z
  .strictObject({
    displayName: displayName.optional(),
    /** `null` removes the sender's own limit, so the system limit applies. */
    hourlyLimit: hourlyLimit.nullable().optional(),
    minDelayMs: minDelayMs.nullable().optional(),
    /** Only `true` is accepted: a default is replaced by choosing another, not by clearing it. */
    isDefault: z.literal(true).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one field to change',
  });
