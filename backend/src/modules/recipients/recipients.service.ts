import type { Config } from '../../config/index.js';
import { AppError } from '../../lib/errors.js';
import { extractCandidates, fileKindOf, RecipientFileError } from './parser.js';
import { classifyRecipients, type Classified } from './validator.js';

/** What the dashboard shows after a lead list is uploaded. See docs/API_SPEC.md, section 5. */
export interface ParsedUpload {
  counts: { rows: number; valid: number; invalid: number; duplicates: number };
  /** Every usable address, once each, in file order. */
  valid: string[];
  /** Up to 100 of the unusable values, for display. `counts.invalid` is the true number. */
  invalid: Classified['invalid'];
  duplicates: Classified['duplicates'];
  /** The header of the column addresses were read from, if the file had one. */
  detectedColumn: string | null;
  truncated: { invalid: boolean; duplicates: boolean };
}

export interface RecipientsService {
  /**
   * Parses and validates an uploaded lead list. Nothing is stored: the result
   * goes back to the browser, and the addresses the user finally schedules are
   * validated again when they are submitted.
   */
  parseUpload(file: { originalName: string; content: Buffer }): ParsedUpload;
}

/** How many problem rows are sent back for display. */
const REPORT_LIMIT = 100;

export function createRecipientsService(config: Config): RecipientsService {
  const { maxRecipientsPerCampaign } = config.limits;

  return {
    parseUpload({ originalName, content }) {
      const kind = fileKindOf(originalName);
      if (!kind) {
        throw new AppError(
          415,
          'UNSUPPORTED_FILE_TYPE',
          'Upload a .csv or .txt file. Other file types are not accepted.',
        );
      }

      let extracted;
      try {
        extracted = extractCandidates(content, kind);
      } catch (error) {
        if (error instanceof RecipientFileError) {
          throw new AppError(422, 'INVALID_FILE', error.message);
        }
        throw error;
      }

      const { valid, invalid, duplicates } = classifyRecipients(extracted.candidates);

      if (valid.length > maxRecipientsPerCampaign) {
        throw new AppError(
          422,
          'TOO_MANY_RECIPIENTS',
          `The file has ${valid.length.toLocaleString('en-US')} addresses. ` +
            `One campaign can have at most ${maxRecipientsPerCampaign.toLocaleString('en-US')}.`,
        );
      }

      return {
        counts: {
          rows: extracted.candidates.length,
          valid: valid.length,
          invalid: invalid.length,
          duplicates: duplicates.length,
        },
        valid,
        invalid: invalid.slice(0, REPORT_LIMIT),
        duplicates: duplicates.slice(0, REPORT_LIMIT),
        detectedColumn: extracted.detectedColumn,
        truncated: {
          invalid: invalid.length > REPORT_LIMIT,
          duplicates: duplicates.length > REPORT_LIMIT,
        },
      };
    },
  };
}
