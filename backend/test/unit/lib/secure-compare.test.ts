import { describe, expect, it } from 'vitest';
import { constantTimeEqual } from '../../../src/lib/secure-compare.js';

describe('constantTimeEqual', () => {
  it('is true for the same secret', () => {
    expect(constantTimeEqual('correct horse battery staple', 'correct horse battery staple')).toBe(
      true,
    );
  });

  it.each([
    ['a different secret of the same length', 'abcdef', 'abcdeg'],
    ['a difference in the first character', 'xbcdef', 'abcdef'],
    ['a prefix of the secret', 'abc', 'abcdef'],
    ['the secret with more after it', 'abcdefg', 'abcdef'],
    ['the empty string', '', 'abcdef'],
    ['a difference in case', 'ABCDEF', 'abcdef'],
    ['a trailing space', 'abcdef ', 'abcdef'],
  ])('is false for %s', (_label, presented, secret) => {
    expect(constantTimeEqual(presented, secret)).toBe(false);
    expect(constantTimeEqual(secret, presented)).toBe(false);
  });

  it('compares values of different lengths without throwing', () => {
    // `timingSafeEqual` alone throws on buffers of unequal length, which would
    // both crash the request and tell the caller the length was wrong.
    expect(() => constantTimeEqual('a', 'a'.repeat(10_000))).not.toThrow();
  });

  it('treats two empty strings as equal, and unicode by its bytes', () => {
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('pässwörd ✓', 'pässwörd ✓')).toBe(true);
    // The same letter, composed and decomposed: different bytes, different secrets.
    expect(constantTimeEqual('ä', 'ä')).toBe(false);
  });
});
