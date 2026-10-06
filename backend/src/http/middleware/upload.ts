import type { RequestHandler } from 'express';
import multer from 'multer';
import type { Config } from '../../config/index.js';

/** The form field a lead list is uploaded in. */
export const UPLOAD_FIELD = 'file';

/**
 * Accepts one small file in memory.
 *
 * In memory, never on disk: the file is parsed and discarded within the
 * request, so there is no upload directory to fill, to serve from by mistake,
 * or to clean up. That is only safe because the size is capped (one megabyte
 * by default), and the cap is enforced while the body is being read, so an
 * oversized upload is cut off instead of being buffered first.
 *
 * Everything else about a multipart body is capped as well: one file, no
 * other fields.
 */
export function singleFileUpload(config: Config): RequestHandler {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.limits.maxUploadBytes,
      files: 1,
      fields: 0,
      parts: 1,
    },
  }).single(UPLOAD_FIELD);
}
