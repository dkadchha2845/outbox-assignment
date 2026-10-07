import { describe, expect, it } from 'vitest';
import { ApiError } from '../services/api';
import { createQueryClient } from './query-client';

const retryRule = () => {
  const retry = createQueryClient().getDefaultOptions().queries?.retry;
  if (typeof retry !== 'function') throw new Error('expected a retry function');
  return retry;
};
const apiError = (status: number) => new ApiError({ status, code: 'X', message: 'x' });

describe('the query client', () => {
  it.each([
    [0, true],
    [500, true],
    [503, true],
    [429, true],
    [400, false],
    [401, false],
    [403, false],
    [404, false],
    [422, false],
  ])('a read that failed with status %i is tried again: %s', (status, expected) => {
    expect(retryRule()(0, apiError(status))).toBe(expected);
  });

  it('gives up after two more tries', () => {
    expect(retryRule()(1, apiError(503))).toBe(true);
    expect(retryRule()(2, apiError(503))).toBe(false);
  });

  it('does not retry something that is not an API failure, such as a bug', () => {
    expect(retryRule()(0, new TypeError('x is not a function'))).toBe(false);
  });

  it('never repeats a write', () => {
    expect(createQueryClient().getDefaultOptions().mutations?.retry).toBe(false);
  });
});
