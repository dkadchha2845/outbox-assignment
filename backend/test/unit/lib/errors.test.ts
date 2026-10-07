import { describe, expect, it } from 'vitest';
import {
  AppError,
  badRequest,
  conflict,
  notFound,
  originNotAllowed,
  rateLimited,
  serviceUnavailable,
  unauthenticated,
  validationError,
} from '../../../src/lib/errors.js';

describe('the error helpers', () => {
  it.each([
    ['badRequest', badRequest('The file is empty.'), 400, 'BAD_REQUEST', 'The file is empty.'],
    [
      'unauthenticated',
      unauthenticated(),
      401,
      'UNAUTHENTICATED',
      'You need to log in to do that.',
    ],
    [
      'originNotAllowed',
      originNotAllowed(),
      403,
      'ORIGIN_NOT_ALLOWED',
      'This request did not come from the dashboard.',
    ],
    ['notFound', notFound('Email'), 404, 'NOT_FOUND', 'Email not found.'],
    ['notFound, unnamed', notFound(), 404, 'NOT_FOUND', 'Resource not found.'],
    ['conflict', conflict('Already scheduled.'), 409, 'CONFLICT', 'Already scheduled.'],
  ] as const)('%s has its status, code, and message', (_name, error, status, code, message) => {
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status, code, message, name: 'AppError', headers: {} });
    expect(error.details).toBeUndefined();
  });

  describe('validationError', () => {
    it('carries every detail, and summarizes them as the first and how many more', () => {
      const details = [
        { path: 'body.hourlyLimit', message: 'must be at most 200' },
        { path: 'body.subject', message: 'is required' },
        { path: 'body.recipients', message: 'must not be empty' },
      ];
      const error = validationError(details);

      expect(error).toMatchObject({ status: 422, code: 'VALIDATION_ERROR', details });
      expect(error.message).toBe('body.hourlyLimit: must be at most 200 (and 2 more)');
    });

    it('says nothing of "more" when there is one', () => {
      expect(validationError([{ path: 'query.page', message: 'must be at least 1' }]).message).toBe(
        'query.page: must be at least 1',
      );
    });

    it('has a general sentence when there are no details, and uses a given one over its own', () => {
      expect(validationError([]).message).toBe('The request is not valid.');
      expect(
        validationError([{ path: 'body.q', message: 'x' }], 'Nothing to search for.').message,
      ).toBe('Nothing to search for.');
    });
  });

  describe('rateLimited', () => {
    it.each([
      [12, '12'],
      [0.2, '1'],
      [0, '1'],
      [-5, '1'],
      [59.01, '60'],
    ])(
      'asks the client to wait %s s as Retry-After: %s, whole and never under one',
      (wait, header) => {
        const error = rateLimited(wait);

        expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
        expect(error.headers).toEqual({ 'Retry-After': header });
      },
    );
  });

  describe('serviceUnavailable', () => {
    it('keeps the cause for the log and out of the message', () => {
      const cause = new Error('connect ECONNREFUSED 10.0.0.5:9200 with password hunter2');
      const error = serviceUnavailable(
        'SEARCH_UNAVAILABLE',
        'Search is temporarily unavailable.',
        cause,
      );

      expect(error).toMatchObject({
        status: 503,
        code: 'SEARCH_UNAVAILABLE',
        message: 'Search is temporarily unavailable.',
        headers: { 'Retry-After': '5' },
      });
      expect(error.cause).toBe(cause);
      expect(error.message).not.toContain('hunter2');
    });

    it('has no cause when none is given', () => {
      expect(serviceUnavailable('QUEUE_UNAVAILABLE', 'x')).not.toHaveProperty('cause');
    });
  });
});
