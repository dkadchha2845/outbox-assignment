import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  extractCandidates,
  fileKindOf,
  RecipientFileError,
} from '../../../src/modules/recipients/parser.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/recipients/${name}`, import.meta.url)));
const csv = (text: string) => extractCandidates(Buffer.from(text, 'utf8'), 'csv');
const txt = (text: string) => extractCandidates(Buffer.from(text, 'utf8'), 'txt');
const values = (result: { candidates: { value: string }[] }) =>
  result.candidates.map((candidate) => candidate.value);

/** The message shown to the user when a file is refused, or null if it was accepted. */
function refusalOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof RecipientFileError) return error.message;
    throw error;
  }
}

describe('fileKindOf', () => {
  it.each([
    ['leads.csv', 'csv'],
    ['LEADS.CSV', 'csv'],
    ['my leads (final).Csv', 'csv'],
    ['notes.txt', 'txt'],
    ['archive.tar.txt', 'txt'],
  ])('accepts %s', (name, kind) => {
    expect(fileKindOf(name)).toBe(kind);
  });

  it.each([
    'leads.xlsx',
    'leads.csv.exe',
    'leads',
    'leads.',
    '.csv.html',
    'script.js',
    'leads.pdf',
    '',
  ])('refuses %s', (name) => {
    expect(fileKindOf(name)).toBeNull();
  });
});

describe('extractCandidates, CSV', () => {
  describe('finding the address column', () => {
    it('uses a column headed "email", wherever it is, and reports the header', () => {
      const result = csv('Name,Email,Phone\nAda,ada@example.com,1\nGrace,grace@example.com,2\n');

      expect(values(result)).toEqual(['ada@example.com', 'grace@example.com']);
      expect(result.detectedColumn).toBe('Email');
    });

    it.each([
      'email',
      'EMAIL',
      'E-mail',
      'Email Address',
      'email_address',
      'e-mail address',
      'Mail',
      'Emails',
    ])('recognizes the header "%s"', (header) => {
      const result = csv(`name,${header}\nAda,ada@example.com\n`);

      expect(values(result)).toEqual(['ada@example.com']);
      expect(result.detectedColumn).toBe(header);
    });

    it('without a header, picks the column where most cells look like addresses', () => {
      const result = csv(
        'Ada,ada@example.com,x@y\nGrace,grace@example.com,none\nAlan,alan@example.com,\n',
      );

      expect(values(result)).toEqual(['ada@example.com', 'grace@example.com', 'alan@example.com']);
      expect(result.detectedColumn).toBeNull();
    });

    it('skips a header it does not recognize and reports it', () => {
      const result = csv('Full name,Work contact\nAda,ada@example.com\nGrace,grace@example.com\n');

      expect(values(result)).toEqual(['ada@example.com', 'grace@example.com']);
      expect(result.detectedColumn).toBe('Work contact');
    });

    it('reads a single column with no header', () => {
      expect(values(csv('ada@example.com\ngrace@example.com\n'))).toEqual([
        'ada@example.com',
        'grace@example.com',
      ]);
    });

    it('ignores every other column, whatever is in them', () => {
      const result = csv(
        'email,notes,=cmd|calc\nada@example.com,"=HYPERLINK(""http://evil.example"")",x\n',
      );

      expect(values(result)).toEqual(['ada@example.com']);
    });
  });

  describe('messy but usable files', () => {
    it('reads a realistic lead list', () => {
      const result = extractCandidates(fixture('leads.csv'), 'csv');

      expect(result.detectedColumn).toBe('Email');
      expect(values(result)).toEqual([
        'john.smith@acme.example',
        'olive@martin-lopez.example',
        'PRIYA.NAIR@Globex.example',
        'chen.wei@initech.example',
        'fatima.khan@umbrella.example',
        'not-an-email',
        'lucas@',
        'John.Smith@acme.example',
        'sarah.wilson@stark.example',
        'diego @wonka.example',
        'hannah.berg@soylent.example',
        'priya.nair@globex.example',
      ]);
    });

    it('reports the line each value came from, counting blank lines', () => {
      const result = extractCandidates(fixture('leads.csv'), 'csv');
      const rowOf = (value: string) => result.candidates.find((c) => c.value === value)?.row;

      expect(rowOf('john.smith@acme.example')).toBe(2);
      // Line 6 of the file is blank, so this row is on line 7.
      expect(rowOf('fatima.khan@umbrella.example')).toBe(7);
      expect(rowOf('not-an-email')).toBe(8);
    });

    it('keeps a quoted field with commas in one cell', () => {
      expect(values(csv('company,email\n"Martin, Lopez & Co",olive@example.com\n'))).toEqual([
        'olive@example.com',
      ]);
    });

    it('keeps a quoted field with a line break in one cell', () => {
      const result = csv(
        'notes,email\n"line one\nline two",ada@example.com\nx,grace@example.com\n',
      );

      expect(values(result)).toEqual(['ada@example.com', 'grace@example.com']);
    });

    it.each([
      ['Windows line endings', 'email\r\nada@example.com\r\ngrace@example.com\r\n'],
      ['old Mac line endings', 'email\rada@example.com\rgrace@example.com\r'],
      ['no final newline', 'email\nada@example.com\ngrace@example.com'],
      ['a byte-order mark', '﻿email\nada@example.com\ngrace@example.com\n'],
      ['blank rows', 'email\n\nada@example.com\n\n\ngrace@example.com\n\n'],
      ['spaces around values', 'email\n  ada@example.com  \n\tgrace@example.com\n'],
      ['trailing commas', 'email,,\nada@example.com,,\ngrace@example.com,,\n'],
      ['semicolons as the delimiter', 'name;email\nAda;ada@example.com\nGrace;grace@example.com\n'],
      ['tabs as the delimiter', 'name\temail\nAda\tada@example.com\nGrace\tgrace@example.com\n'],
    ])('handles %s', (_label, text) => {
      expect(values(csv(text))).toEqual(['ada@example.com', 'grace@example.com']);
    });

    it('uses one delimiter per file, so the others are ordinary characters', () => {
      const commas = csv('company,email\nMartin; Lopez & Co,olive@example.com\n');
      const semicolons = csv('company;email\nMartin, Lopez & Co;olive@example.com\n');

      expect(values(commas)).toEqual(['olive@example.com']);
      expect(values(semicolons)).toEqual(['olive@example.com']);
    });

    it('handles rows with too few or too many cells', () => {
      const result = csv(
        'name,email\nAda,ada@example.com\nJustAName\nGrace,grace@example.com,extra,cells\n',
      );

      expect(values(result)).toEqual(['ada@example.com', 'grace@example.com']);
    });

    it('skips rows whose address cell is empty', () => {
      expect(
        values(csv('name,email\nAda,ada@example.com\nNobody,\nGrace,grace@example.com\n')),
      ).toEqual(['ada@example.com', 'grace@example.com']);
    });

    it('passes on values that are not addresses, for the validator to report', () => {
      expect(values(csv('email\nada@example.com\nnot-an-email\n'))).toEqual([
        'ada@example.com',
        'not-an-email',
      ]);
    });

    it('survives a stray quotation mark in a cell', () => {
      expect(values(csv('name,email\nAda "the first" L,ada@example.com\n'))).toEqual([
        'ada@example.com',
      ]);
    });
  });

  describe('files it refuses, with a message for the user', () => {
    it.each([
      ['a quoted value that is never closed', 'email\n"ada@example.com'],
      ['a quotation mark alone', '"'],
      ['a quote closed in the middle of a value', 'email,name\n"ada"@example.com",Ada'],
    ])('%s: says what to look for, in its own words and not the CSV library’s', (_label, text) => {
      const message = refusalOf(() => csv(text));

      expect(message).toBe(
        'The file could not be read as CSV. Check for an unclosed quotation mark.',
      );
      // The library's message names its internals: a code, a line, a column.
      expect(message).not.toMatch(/CSV_|line \d|Quote Not Closed/i);
    });

    it.each([
      ['an empty file', '', /empty/],
      ['only a header', 'name,email\n', /No email addresses/],
      ['only blank lines', '\n\n\n', /no rows|No email addresses/],
      ['no address anywhere', 'name,phone\nAda,555\nGrace,556\n', /No email addresses/],
    ])('%s', (_label, text, message) => {
      expect(refusalOf(() => csv(text))).toMatch(message);
    });

    it('a binary file renamed to .csv', () => {
      const png = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]);

      expect(refusalOf(() => extractCandidates(png, 'csv'))).toMatch(
        /not UTF-8 text|not a text file/,
      );
    });

    it('text containing NUL bytes', () => {
      expect(refusalOf(() => csv('email\nada@example.com\u0000\n'))).toMatch(/not a text file/);
    });

    it('a file in a legacy encoding, instead of corrupting the addresses', () => {
      const latin1 = Buffer.from('email\njosé@example.com\n', 'latin1');

      expect(refusalOf(() => extractCandidates(latin1, 'csv'))).toMatch(/not UTF-8 text/);
    });

    it.each([
      ['little-endian', 'utf16le', [0xff, 0xfe]],
      ['big-endian', 'utf16le', [0xfe, 0xff]],
    ] as const)('a UTF-16 %s file, saying how to fix it', (_label, encoding, bom) => {
      const file = Buffer.concat([
        Buffer.from(bom),
        Buffer.from('email\nada@example.com\n', encoding),
      ]);

      expect(refusalOf(() => extractCandidates(file, 'csv'))).toMatch(/UTF-16.*Save it as UTF-8/);
    });
  });

  it('reads 10,000 rows quickly', () => {
    const rows = Array.from({ length: 10_000 }, (_unused, i) => `Lead ${i},lead-${i}@example.com`);
    const started = Date.now();

    const result = csv(`name,email\n${rows.join('\n')}\n`);

    expect(result.candidates).toHaveLength(10_000);
    expect(result.candidates.at(-1)).toEqual({ row: 10_001, value: 'lead-9999@example.com' });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('extractCandidates, plain text', () => {
  it('reads addresses separated by new lines, commas, semicolons, and spaces', () => {
    const result = extractCandidates(fixture('leads.txt'), 'txt');

    expect(values(result)).toEqual([
      'ada@example.com',
      'grace@example.com',
      'alan@example.com',
      'linus@example.com',
      'margaret@example.com',
      'katherine@example.com',
      'not-an-address',
      'ada@example.com',
    ]);
    expect(result.detectedColumn).toBeNull();
  });

  it('reports the line each value came from', () => {
    const result = extractCandidates(fixture('leads.txt'), 'txt');

    expect(result.candidates.map((candidate) => candidate.row)).toEqual([1, 2, 2, 2, 4, 4, 5, 6]);
  });

  it('does not treat the first line as a header', () => {
    expect(values(txt('first@example.com\nsecond@example.com\n'))).toEqual([
      'first@example.com',
      'second@example.com',
    ]);
  });

  it.each([
    ['an empty file', '', /empty/],
    ['only whitespace', '  \n\t\n', /No email addresses/],
  ])('refuses %s', (_label, text, message) => {
    expect(refusalOf(() => txt(text))).toMatch(message);
  });
});
