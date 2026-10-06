import { describe, expect, it } from 'vitest';
import { checkAddress, classifyRecipients } from '../../../src/modules/recipients/validator.js';

describe('checkAddress', () => {
  describe('accepts', () => {
    it.each([
      'ada@example.com',
      'ada.lovelace@example.com',
      'ada+outreach@example.com',
      'ada_lovelace-1@example.com',
      "o'brien@example.ie",
      'a@b.co',
      'ada@mail.sub.example.co.uk',
      'ada@my-company.example',
      'ada@123.example',
      'ada@xn--bcher-kva.example',
      'ada@example.xn--p1ai',
      '1234567890@example.com',
      `${'a'.repeat(64)}@example.com`,
    ])('%s', (address) => {
      expect(checkAddress(address)).toEqual({ ok: true, address });
    });
  });

  describe('normalizes', () => {
    it.each([
      ['  ada@example.com  ', 'ada@example.com'],
      ['\tada@example.com\n', 'ada@example.com'],
      ['Ada.Lovelace@Example.COM', 'ada.lovelace@example.com'],
      ['Ada Lovelace <ada@example.com>', 'ada@example.com'],
      ['"Lovelace, Ada" <Ada@Example.com>', 'ada@example.com'],
      ['<ada@example.com>', 'ada@example.com'],
    ])('%s to %s', (raw, address) => {
      expect(checkAddress(raw)).toEqual({ ok: true, address });
    });
  });

  describe('rejects as invalid syntax', () => {
    it.each([
      ['an empty string', ''],
      ['only spaces', '   '],
      ['no @', 'ada.example.com'],
      ['nothing before the @', '@example.com'],
      ['nothing after the @', 'ada@'],
      ['two @ signs', 'ada@home@example.com'],
      ['no dot in the domain', 'ada@localhost'],
      ['a one-letter top-level domain', 'ada@example.c'],
      ['a numeric top-level domain', 'ada@example.123'],
      ['an IP address as the domain', 'ada@192.168.1.10'],
      ['an IP literal as the domain', 'ada@[192.168.1.10]'],
      ['a leading dot in the name', '.ada@example.com'],
      ['a trailing dot in the name', 'ada.@example.com'],
      ['two dots together in the name', 'ada..lovelace@example.com'],
      ['two dots together in the domain', 'ada@example..com'],
      ['a domain starting with a hyphen', 'ada@-example.com'],
      ['a domain label ending with a hyphen', 'ada@example-.com'],
      ['a domain starting with a dot', 'ada@.example.com'],
      ['a trailing dot on the domain', 'ada@example.com.'],
      ['a space inside the name', 'ada lovelace@example.com'],
      ['a space before the domain', 'ada @example.com'],
      ['a comma in place of a dot', 'ada@example,com'],
      ['an underscore in the domain', 'ada@my_company.example'],
      ['a quoted name', '"ada lovelace"@example.com'],
      ['non-ASCII letters in the name', 'josé@example.com'],
      ['a non-ASCII domain not in its ASCII form', 'ada@bücher.example'],
      ['a URL', 'https://example.com/ada'],
      ['a mailto link', 'mailto:ada@example.com'],
      ['two addresses in one value', 'ada@example.com;grace@example.com'],
      ['a header injection attempt', 'ada@example.com\nBcc: victim@example.com'],
      ['empty angle brackets', 'Ada Lovelace <>'],
      ['a script tag', '<script>alert(1)</script>@example.com'],
    ])('%s', (_label, value) => {
      expect(checkAddress(value)).toEqual({ ok: false, reason: 'INVALID_SYNTAX' });
    });
  });

  describe('rejects as too long', () => {
    it('a name of more than 64 characters', () => {
      expect(checkAddress(`${'a'.repeat(65)}@example.com`)).toEqual({
        ok: false,
        reason: 'TOO_LONG',
      });
    });

    it('an address of more than 254 characters, even if every part of it is well formed', () => {
      const domain = `${['a', 'b', 'c', 'd', 'e'].map((letter) => letter.repeat(60)).join('.')}.com`;
      const address = `ada@${domain}`;

      expect(address.length).toBeGreaterThan(254);
      expect(checkAddress(address)).toEqual({ ok: false, reason: 'TOO_LONG' });
    });

    it('accepts an address of exactly 254 characters', () => {
      const domain = `${['a', 'b', 'c'].map((letter) => letter.repeat(60)).join('.')}.${'d'.repeat(61)}.com`;
      const address = `ada.l@${domain}`;

      expect(address).toHaveLength(254);
      expect(checkAddress(address)).toEqual({ ok: true, address });
    });
  });
});

describe('classifyRecipients', () => {
  const rows = (values: string[]) => values.map((value, index) => ({ row: index + 1, value }));

  it('sorts values into valid, invalid, and duplicate, with the row of each problem', () => {
    const result = classifyRecipients(
      rows(['ada@example.com', 'not-an-address', 'grace@example.com', 'ada@example.com', 'lucas@']),
    );

    expect(result).toEqual({
      valid: ['ada@example.com', 'grace@example.com'],
      invalid: [
        { row: 2, value: 'not-an-address', reason: 'INVALID_SYNTAX' },
        { row: 5, value: 'lucas@', reason: 'INVALID_SYNTAX' },
      ],
      duplicates: [{ row: 4, value: 'ada@example.com' }],
    });
  });

  it('treats addresses that differ only in case or surrounding spaces as the same', () => {
    const result = classifyRecipients(
      rows(['Ada@Example.com', 'ada@example.com', '  ADA@EXAMPLE.COM ', 'Ada <ada@example.com>']),
    );

    expect(result.valid).toEqual(['ada@example.com']);
    expect(result.duplicates.map((duplicate) => duplicate.row)).toEqual([2, 3, 4]);
  });

  it('does not treat plus-addresses or dots as the same mailbox', () => {
    const result = classifyRecipients(
      rows(['ada@example.com', 'ada+one@example.com', 'a.da@example.com']),
    );

    expect(result.valid).toHaveLength(3);
    expect(result.duplicates).toEqual([]);
  });

  it('keeps the first occurrence in its place, which becomes the sending order', () => {
    const result = classifyRecipients(
      rows(['c@example.com', 'a@example.com', 'c@example.com', 'b@example.com', 'a@example.com']),
    );

    expect(result.valid).toEqual(['c@example.com', 'a@example.com', 'b@example.com']);
  });

  it('counts every row exactly once', () => {
    const inputs = rows([
      'ada@example.com',
      'ada@example.com',
      'bad',
      'grace@example.com',
      'bad',
      'GRACE@example.com',
    ]);

    const { valid, invalid, duplicates } = classifyRecipients(inputs);

    expect(valid.length + invalid.length + duplicates.length).toBe(inputs.length);
    expect([valid.length, invalid.length, duplicates.length]).toEqual([2, 2, 2]);
  });

  it('shortens an absurdly long invalid value in the report', () => {
    const { invalid } = classifyRecipients(rows(['x'.repeat(5000)]));

    expect(invalid[0]?.value.length).toBeLessThanOrEqual(101);
  });

  it('returns three empty lists for no input', () => {
    expect(classifyRecipients([])).toEqual({ valid: [], invalid: [], duplicates: [] });
  });

  it('classifies 10,000 values quickly', () => {
    const inputs = rows(
      Array.from({ length: 10_000 }, (_unused, i) => `lead-${i % 9000}@example.com`),
    );
    const started = Date.now();

    const result = classifyRecipients(inputs);

    expect(result.valid).toHaveLength(9000);
    expect(result.duplicates).toHaveLength(1000);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
