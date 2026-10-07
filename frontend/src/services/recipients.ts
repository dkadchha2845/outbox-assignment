import { api } from './api';

/** Why the server would not take a value as an address. */
export type AddressProblem = 'INVALID_SYNTAX' | 'TOO_LONG';

/** `POST /api/emails/recipients/parse`: what the server made of an uploaded list. */
export interface ParsedRecipients {
  /** Exact, also when the lists below are cut short. */
  counts: { rows: number; valid: number; invalid: number; duplicates: number };
  /** Every usable address, each once. Never cut short. */
  valid: string[];
  /** At most 100, for display. `row` is the line of the file. */
  invalid: { row: number; value: string; reason: AddressProblem }[];
  duplicates: { row: number; value: string }[];
  detectedColumn: string | null;
  truncated: { invalid: boolean; duplicates: boolean };
}

/**
 * Sends a `.csv` or `.txt` file to be parsed. The server does the parsing
 * and the validation; nothing is stored by this call.
 */
export function parseRecipientFile(file: File): Promise<ParsedRecipients> {
  const form = new FormData();
  form.append('file', file);
  return api.post<ParsedRecipients>('/api/emails/recipients/parse', form);
}
