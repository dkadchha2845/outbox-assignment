/**
 * Decides which values are usable email addresses, and which of those repeat.
 * Pure. Used for uploaded files and, again, for the recipient list of every
 * schedule request: the backend is the authority, whatever the browser showed.
 *
 * The rules are deliberately conservative: an address this accepts is one a
 * mail server will take. A few unusual but technically legal forms are
 * rejected (quoted local parts, IP-literal domains, non-ASCII local parts),
 * because for outreach a rejected oddity costs nothing and an accepted typo
 * costs a bounce.
 */

export type AddressProblem = 'INVALID_SYNTAX' | 'TOO_LONG';

export type AddressCheck = { ok: true; address: string } | { ok: false; reason: AddressProblem };

/** RFC 5321 limits. */
const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;

/** Dot-separated runs of the characters allowed unquoted. No leading, trailing, or double dots. */
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;

/**
 * At least two labels of letters, digits, and inner hyphens, ending in an
 * alphabetic top-level domain or an internationalized one in its ASCII form.
 */
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Checks one value and returns the address in the form it is stored and
 * compared in: trimmed and lowercased.
 *
 * Lowercasing the part before the @ is technically lossy (a server may treat
 * `Ada@` and `ada@` as different mailboxes) but no mainstream provider does,
 * and treating them as one is what stops a lead from being emailed twice.
 */
export function checkAddress(raw: string): AddressCheck {
  let value = raw.trim();

  // "Ada Lovelace <ada@example.com>", as mail clients export contacts.
  const bracketed = /<([^<>]*)>$/.exec(value);
  if (bracketed) value = (bracketed[1] ?? '').trim();

  value = value.toLowerCase();

  if (value.length > MAX_ADDRESS_LENGTH) return { ok: false, reason: 'TOO_LONG' };

  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return { ok: false, reason: 'INVALID_SYNTAX' };

  const local = value.slice(0, at);
  const domain = value.slice(at + 1);

  if (local.length > MAX_LOCAL_LENGTH) return { ok: false, reason: 'TOO_LONG' };
  if (!LOCAL_PART.test(local) || !DOMAIN.test(domain)) {
    return { ok: false, reason: 'INVALID_SYNTAX' };
  }

  return { ok: true, address: value };
}

export interface RecipientInput {
  /** Where the value came from: a line of a file, or a position in a list. */
  row: number;
  value: string;
}

export interface Classified {
  /** Usable addresses in their first-seen order, each exactly once. */
  valid: string[];
  invalid: { row: number; value: string; reason: AddressProblem }[];
  /** Later occurrences of an address already in `valid`. */
  duplicates: { row: number; value: string }[];
}

/** Longest value echoed back in a report. A whole paragraph pasted into a cell is not shown in full. */
const MAX_REPORTED_VALUE = 100;
const reported = (value: string): string =>
  value.length <= MAX_REPORTED_VALUE ? value : `${value.slice(0, MAX_REPORTED_VALUE)}…`;

/**
 * Sorts values into valid, invalid, and duplicate. Order is preserved: the
 * first occurrence of an address keeps its place, which later becomes its
 * place in the sending order.
 */
export function classifyRecipients(inputs: readonly RecipientInput[]): Classified {
  const seen = new Set<string>();
  const result: Classified = { valid: [], invalid: [], duplicates: [] };

  for (const { row, value } of inputs) {
    const check = checkAddress(value);
    if (!check.ok) {
      result.invalid.push({ row, value: reported(value.trim()), reason: check.reason });
    } else if (seen.has(check.address)) {
      result.duplicates.push({ row, value: check.address });
    } else {
      seen.add(check.address);
      result.valid.push(check.address);
    }
  }

  return result;
}
