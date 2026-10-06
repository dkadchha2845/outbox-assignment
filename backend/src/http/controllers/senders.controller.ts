import type { SenderService } from '../../modules/senders/sender.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { validated } from '../middleware/validate.js';
import { idParams } from '../schemas/common.js';
import { createSenderBody, updateSenderBody } from '../schemas/senders.js';

export function createSendersController(senders: SenderService) {
  return {
    /** GET /api/senders */
    list: validated({}, async (_input, req, res) => {
      sendSuccess(res, await senders.list(currentUser(req).id));
    }),

    /** POST /api/senders */
    create: validated({ body: createSenderBody }, async ({ body }, req, res) => {
      const sender = await senders.create(currentUser(req).id, body, { ip: req.ip ?? null });
      sendSuccess(res, sender, { status: 201 });
    }),

    /** PATCH /api/senders/:id */
    update: validated({ params: idParams, body: updateSenderBody }, async (input, req, res) => {
      sendSuccess(res, await senders.update(currentUser(req).id, input.params.id, input.body));
    }),
  };
}

export type SendersController = ReturnType<typeof createSendersController>;
