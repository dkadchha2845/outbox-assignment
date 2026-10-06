import { parse as parseCsv } from 'csv-parse/sync';

/**
 * Turns the bytes of an uploaded lead list into candidate address values, each
 * with the line it came from. Pure: bytes in, values out. It does not judge
 * whether a value is a valid address; that is validator.ts.
 *
 * The upload is untrusted. Nothing here executes it, writes it to disk, or
 * trusts its name or declared type beyond choosing between the two parsers.
 */

export type RecipientFileKind = 'csv' | 'txt';

export interface Candidate {
  /** Line number in the file, from 1, for pointing a user at a bad row. */
  row: number;
  /** The cell or token as found, trimmed. */
  value: string;
}

export interface ExtractedCandidates {
  candidates: Candidate[];
  /** The header of the column addresses were read from, when the file has one. */
  detectedColumn: string | null;
}

/** A file that cannot be used at all. The message is written for the person who uploaded it. */
export class RecipientFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecipientFileError';
  }
}

/** Decides the parser from the file name. Returns null for anything but .csv and .txt. */
export function fileKindOf(filename: string): RecipientFileKind | null {
  const extension = /\.([a-z0-9]+)$/i.exec(filename.trim())?.[1]?.toLowerCase();
  return extension === 'csv' || extension === 'txt' ? extension : null;
}

/** Header names that mark the address column, compared without case, spaces, or punctuation. */
const EMAIL_HEADERS = new Set([
  'email',
  'emails',
  'emailaddress',
  'emailid',
  'mail',
  'mailaddress',
]);
const normalizeHeader = (cell: string): string => cell.toLowerCase().replace(/[^a-z]/g, '');

/** How many rows to look at when the file has no recognizable header. */
const COLUMN_DETECTION_SAMPLE = 100;

function decode(buffer: Buffer): string {
  if (buffer.length === 0) throw new RecipientFileError('The file is empty.');

  // A UTF-16 file is valid text to its author but not to a UTF-8 decoder.
  // Say what to do about it instead of reporting "binary".
  const utf16 =
    (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);
  if (utf16) {
    throw new RecipientFileError(
      'The file is saved as UTF-16. Save it as UTF-8 (in Excel: "CSV UTF-8") and upload it again.',
    );
  }

  let text: string;
  try {
    // `fatal` makes invalid byte sequences an error instead of silently
    // replacing them, which would corrupt addresses. A leading BOM is removed.
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new RecipientFileError('The file is not UTF-8 text. Upload a .csv or .txt file.');
  }

  if (text.includes('\u0000')) {
    throw new RecipientFileError('The file is not a text file. Upload a .csv or .txt file.');
  }
  return text;
}

/** Plain text: addresses separated by new lines, commas, semicolons, or spaces. */
function fromText(text: string): ExtractedCandidates {
  const candidates: Candidate[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, index) => {
    for (const token of line.split(/[\s,;]+/)) {
      if (token !== '') candidates.push({ row: index + 1, value: token });
    }
  });
  return { candidates, detectedColumn: null };
}

interface CsvRecord {
  record: string[];
  info: { lines: number };
}

/**
 * A file uses one delimiter throughout. Spreadsheets export with ',' or, in
 * many locales, ';'; some tools use tabs. Whichever appears most in the first
 * line of the file is taken to be it; a first line with none of them means a
 * single column. Accepting all three at once would split "Martin; Lopez" in a
 * comma-separated file, or a value that merely starts with a tab.
 */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== '') ?? '';
  const count = (delimiter: string): number => firstLine.split(delimiter).length - 1;
  return [',', ';', '\t'].reduce((best, candidate) =>
    count(candidate) > count(best) ? candidate : best,
  );
}

function fromCsv(text: string): ExtractedCandidates {
  let records: CsvRecord[];
  try {
    records = parseCsv(text, {
      delimiter: detectDelimiter(text),
      trim: true,
      skip_empty_lines: true,
      // Real lead lists have ragged rows and stray quotes. Read what can be
      // read; a row that yields no address is simply skipped or reported.
      relax_column_count: true,
      relax_quotes: true,
      // With `info`, each result is { record, info } instead of a bare array.
      info: true,
    }) as unknown as CsvRecord[];
  } catch {
    throw new RecipientFileError(
      'The file could not be read as CSV. Check for an unclosed quotation mark.',
    );
  }

  const [first, ...rest] = records;
  if (!first) throw new RecipientFileError('The file contains no rows.');

  // 1. A header that names the address column settles it.
  const namedColumn = first.record.findIndex((cell) => EMAIL_HEADERS.has(normalizeHeader(cell)));
  if (namedColumn !== -1) {
    return {
      candidates: cellsOf(rest, namedColumn),
      detectedColumn: first.record[namedColumn] ?? null,
    };
  }

  // 2. Otherwise, the column where the most cells look like addresses.
  const sample = records.slice(0, COLUMN_DETECTION_SAMPLE);
  const width = Math.max(...sample.map(({ record }) => record.length));
  let column = -1;
  let best = 0;
  for (let index = 0; index < width; index += 1) {
    const hits = sample.filter(({ record }) => record[index]?.includes('@')).length;
    if (hits > best) {
      best = hits;
      column = index;
    }
  }
  if (column === -1) {
    throw new RecipientFileError(
      'No email addresses were found. The file needs a column of addresses, ideally headed "email".',
    );
  }

  // If the first row has no address in that column, it is a header with a name
  // we did not recognize ("Contact", "Work address"); skip it and report it.
  const firstCell = first.record[column] ?? '';
  const hasHeader = !firstCell.includes('@');
  return {
    candidates: cellsOf(hasHeader ? rest : records, column),
    detectedColumn: hasHeader && firstCell !== '' ? firstCell : null,
  };
}

function cellsOf(records: CsvRecord[], column: number): Candidate[] {
  const candidates: Candidate[] = [];
  for (const { record, info } of records) {
    const value = record[column]?.trim() ?? '';
    // A row with nothing in the address column is a blank row for our purposes.
    if (value !== '') candidates.push({ row: info.lines, value });
  }
  return candidates;
}

/**
 * Reads candidate address values out of a lead list.
 *
 * @throws RecipientFileError if the file is empty, is not UTF-8 text, cannot
 *   be parsed, or contains nothing that looks like an address column.
 */
export function extractCandidates(buffer: Buffer, kind: RecipientFileKind): ExtractedCandidates {
  const text = decode(buffer);
  const extracted = kind === 'txt' ? fromText(text) : fromCsv(text);

  if (extracted.candidates.length === 0) {
    throw new RecipientFileError('No email addresses were found in the file.');
  }
  return extracted;
}
