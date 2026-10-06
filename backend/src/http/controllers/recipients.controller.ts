import type { Request, Response } from 'express';
import { validationError } from '../../lib/errors.js';
import type { RecipientsService } from '../../modules/recipients/recipients.service.js';
import { sendSuccess } from '../envelope.js';
import { UPLOAD_FIELD } from '../middleware/upload.js';

export function createRecipientsController(recipients: RecipientsService) {
  return {
    /** POST /api/emails/recipients/parse (multipart/form-data, one file) */
    parse: (req: Request, res: Response): void => {
      const { file } = req;
      if (!file) {
        throw validationError([
          {
            path: UPLOAD_FIELD,
            message: `Attach a .csv or .txt file in the "${UPLOAD_FIELD}" field`,
          },
        ]);
      }

      sendSuccess(
        res,
        recipients.parseUpload({ originalName: file.originalname, content: file.buffer }),
      );
    },
  };
}

export type RecipientsController = ReturnType<typeof createRecipientsController>;
