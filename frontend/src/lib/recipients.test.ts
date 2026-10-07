import { describe, expect, it } from 'vitest';
import { enterAddresses, normalizeAddress } from './recipients';

describe('normalizeAddress', () => {
  it.each([
    ['ada@example.com', 'ada@example.com'],
    ['  Ada.Lovelace@Example.COM ', 'ada.lovelace@example.com'],
    ['Ada Lovelace <ada@example.com>', 'ada@example.com'],
    ['first.last+tag@sub.example.co.uk', 'first.last+tag@sub.example.co.uk'],
    ["o'brien@example.ie", "o'brien@example.ie"],
    ['a@xn--bcher-kva.example', 'a@xn--bcher-kva.example'],
  ])('takes %j as %j', (raw, expected) => {
    expect(normalizeAddress(raw)).toBe(expected);
  });

  it.each([
    'bob@',
    '@example.com',
    'no-at-sign',
    'two@@example.com',
    '.dot@example.com',
    'dot.@example.com',
    'double..dot@example.com',
    'space in@example.com',
    'ada@localhost',
    'ada@example',
    'ada@-example.com',
    'ada@example.c',
    'ada@[192.168.0.1]',
    '"quoted name"@example.com',
    'jürgen@example.com',
    '',
    '   ',
  ])('refuses %j, as the server does', (raw) => {
    expect(normalizeAddress(raw)).toBeNull();
  });

  it('refuses a local part over 64 characters and an address over 254', () => {
    const label = 'b'.repeat(60);
    const domain = (labels: number) =>
      `${Array.from({ length: labels }, () => label).join('.')}.com`;

    expect(normalizeAddress(`${'a'.repeat(64)}@example.com`)).not.toBeNull();
    expect(normalizeAddress(`${'a'.repeat(65)}@example.com`)).toBeNull();
    // 250 characters, then 311.
    expect(normalizeAddress(`ada@${domain(4)}`)).not.toBeNull();
    expect(normalizeAddress(`ada@${domain(5)}`)).toBeNull();
  });
});

describe('enterAddresses', () => {
  it('splits on commas, semicolons, spaces, and line breaks', () => {
    expect(enterAddresses('a@x.io, b@x.io;c@x.io d@x.io\ne@x.io\tf@x.io', [])).toEqual({
      added: ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io', 'e@x.io', 'f@x.io'],
      rejected: [],
    });
  });

  it('adds an address once, however it is capitalised, and not one that is already there', () => {
    expect(enterAddresses('Ada@x.io ada@x.io new@x.io old@x.io', ['old@x.io'])).toEqual({
      added: ['ada@x.io', 'new@x.io'],
      rejected: [],
    });
  });

  it('hands back what is not an address, as it was typed', () => {
    expect(enterAddresses('ada@x.io, Bob@, nope', [])).toEqual({
      added: ['ada@x.io'],
      rejected: ['Bob@', 'nope'],
    });
  });

  it('makes nothing of nothing', () => {
    expect(enterAddresses('  , ;  ', [])).toEqual({ added: [], rejected: [] });
  });
});
