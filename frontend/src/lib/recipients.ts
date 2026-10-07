/**
 * Whether what the user typed is an email address, by the server's rule
 * (backend/src/modules/recipients/validator.ts), so that a typo is pointed
 * out as it is typed. The server applies the rule again to every schedule
 * request, and its answer is the one that counts.
 */
const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
/** Dot-separated runs of the characters allowed unquoted. No leading, trailing, or double dots. */
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
/** At least two labels, ending in an alphabetic top-level domain or an internationalized one. */
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** The address as it is stored and compared (trimmed, lowercased), or null if it is not one. */
export function normalizeAddress(raw: string): string | null {
  let value = raw.trim();

  // "Ada Lovelace <ada@example.com>", as mail clients write contacts.
  const bracketed = /<([^<>]*)>$/.exec(value);
  if (bracketed) value = (bracketed[1] ?? '').trim();

  value = value.toLowerCase();
  if (value.length > MAX_ADDRESS_LENGTH) return null;

  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return null;

  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > MAX_LOCAL_LENGTH) return null;
  return LOCAL_PART.test(local) && DOMAIN.test(domain) ? value : null;
}

export interface EnteredAddresses {
  /** Usable, in the order typed, each once, and none that was already in the list. */
  added: string[];
  /** What was typed and is not an address, as typed. */
  rejected: string[];
}

/**
 * Splits what was typed or pasted into addresses. Commas, semicolons, and
 * any white space separate them, so a column copied from a spreadsheet works.
 */
export function enterAddresses(text: string, existing: readonly string[]): EnteredAddresses {
  const known = new Set(existing);
  const added: string[] = [];
  const rejected: string[] = [];

  for (const piece of text.split(/[\s,;]+/).filter(Boolean)) {
    const address = normalizeAddress(piece);
    if (address === null) rejected.push(piece);
    else if (!known.has(address)) {
      known.add(address);
      added.push(address);
    }
  }
  return { added, rejected };
}
