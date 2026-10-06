import { validationError } from '../../lib/errors.js';
import type { ScheduleService } from '../../modules/campaigns/schedule.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { validated } from '../middleware/validate.js';
import { idempotencyKey, scheduleBody } from '../schemas/schedule.js';

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

export function createCampaignsController(scheduler: ScheduleService) {
  return {
    /** POST /api/emails/schedule */
    schedule: validated({ body: scheduleBody }, async ({ body }, req, res) => {
      const header = req.get(IDEMPOTENCY_HEADER);
      const key = header === undefined ? null : idempotencyKey.safeParse(header);
      if (key && !key.success) {
        throw validationError([
          {
            path: `headers.${IDEMPOTENCY_HEADER}`,
            message: key.error.issues[0]?.message ?? 'is not valid',
          },
        ]);
      }

      const result = await scheduler.schedule(currentUser(req).id, body, {
        idempotencyKey: key ? key.data : null,
        ip: req.ip ?? null,
      });

      // 201 when a campaign was created; 200 when this request repeated an
      // earlier one and the original result is being returned.
      sendSuccess(res, result, { status: result.replayed ? 200 : 201 });
    }),
  };
}

export type CampaignsController = ReturnType<typeof createCampaignsController>;
