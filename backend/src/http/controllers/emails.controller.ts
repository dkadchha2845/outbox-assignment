import type { EmailService } from '../../modules/emails/email.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { validated } from '../middleware/validate.js';
import { idParams } from '../schemas/common.js';
import { scheduledQuery, sentQuery } from '../schemas/emails.js';

export function createEmailsController(emails: EmailService) {
  return {
    /** GET /api/emails/scheduled */
    listScheduled: validated({ query: scheduledQuery }, async ({ query }, req, res) => {
      const { items, meta } = await emails.listScheduled(currentUser(req).id, query);
      sendSuccess(res, items, { meta });
    }),

    /** GET /api/emails/sent */
    listSent: validated({ query: sentQuery }, async ({ query }, req, res) => {
      const { items, meta } = await emails.listSent(currentUser(req).id, query);
      sendSuccess(res, items, { meta });
    }),

    /** GET /api/emails/counts */
    counts: validated({}, async (_input, req, res) => {
      sendSuccess(res, await emails.counts(currentUser(req).id));
    }),

    /** GET /api/emails/:id */
    detail: validated({ params: idParams }, async ({ params }, req, res) => {
      sendSuccess(res, await emails.detail(currentUser(req).id, params.id));
    }),
  };
}

export type EmailsController = ReturnType<typeof createEmailsController>;
