import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toHttpFailure } from '../../../src/http/middleware/error-handler.js';
import {
  AppError,
  notFound,
  rateLimited,
  serviceUnavailable,
  unauthenticated,
  validationError,
} from '../../../src/lib/errors.js';

/** Shaped like the errors Prisma raises with the pg driver adapter. */
function prismaError(code: string, cause: Record<string, unknown> = {}) {
  return Object.assign(
    new Error('Invalid `db.user.create()` invocation in /srv/app/src/users.ts:31:18 ...'),
    { name: 'PrismaClientKnownRequestError', code, meta: { driverAdapterError: { cause } } },
  );
}

describe('toHttpFailure', () => {
  describe('errors the application raised on purpose', () => {
    it('passes an AppError through unchanged', () => {
      expect(toHttpFailure(notFound('Email'))).toEqual({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Email not found.',
        headers: {},
        unexpected: false,
      });
    });

    it('carries validation details', () => {
      const failure = toHttpFailure(
        validationError([
          { path: 'body.subject', message: 'Required' },
          { path: 'body.hourlyLimit', message: 'Too big' },
        ]),
      );

      expect(failure).toMatchObject({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'body.subject: Required (and 1 more)',
        unexpected: false,
      });
      expect(failure.details).toHaveLength(2);
    });

    it('carries Retry-After for a rate limit, rounded up to whole seconds', () => {
      expect(toHttpFailure(rateLimited(12.2))).toMatchObject({
        status: 429,
        code: 'RATE_LIMITED',
        headers: { 'Retry-After': '13' },
      });
    });

    it('maps the other helpers to their status codes', () => {
      expect(toHttpFailure(unauthenticated())).toMatchObject({ status: 401, unexpected: false });
      expect(
        toHttpFailure(serviceUnavailable('SEARCH_UNAVAILABLE', 'Search is unavailable.')),
      ).toMatchObject({ status: 503, code: 'SEARCH_UNAVAILABLE', headers: { 'Retry-After': '5' } });
    });

    it('reports a deliberate 5xx to the operator as well', () => {
      expect(
        toHttpFailure(new AppError(503, 'QUEUE_UNAVAILABLE', 'Queue is down.')).unexpected,
      ).toBe(true);
    });
  });

  describe('validation errors thrown by Zod', () => {
    it('become a 422 with one detail per issue', () => {
      const schema = z.object({ subject: z.string().min(1), recipients: z.array(z.email()) });
      const result = schema.safeParse({ subject: '', recipients: ['ok@example.com', 'nope'] });
      if (result.success) throw new Error('expected the schema to reject this');

      const failure = toHttpFailure(result.error);

      expect(failure).toMatchObject({ status: 422, code: 'VALIDATION_ERROR', unexpected: false });
      expect(failure.details?.map((detail) => detail.path)).toEqual(['subject', 'recipients.1']);
    });
  });

  describe('malformed request bodies', () => {
    it.each([
      ['entity.parse.failed', 400, 'BAD_REQUEST'],
      ['entity.too.large', 413, 'PAYLOAD_TOO_LARGE'],
      ['charset.unsupported', 415, 'UNSUPPORTED_MEDIA_TYPE'],
      ['encoding.unsupported', 415, 'UNSUPPORTED_MEDIA_TYPE'],
      ['request.aborted', 400, 'BAD_REQUEST'],
    ])('maps body-parser type %s to %i %s', (type, status, code) => {
      const error = Object.assign(new SyntaxError('Unexpected token } in JSON at position 17'), {
        type,
      });

      const failure = toHttpFailure(error);

      expect(failure).toMatchObject({ status, code, unexpected: false });
      expect(failure.message).not.toContain('position 17');
    });
  });

  describe('database errors', () => {
    it('maps a unique violation to 409', () => {
      expect(toHttpFailure(prismaError('P2002'))).toMatchObject({ status: 409, code: 'CONFLICT' });
    });

    it('maps a foreign-key violation to 409', () => {
      expect(toHttpFailure(prismaError('P2003'))).toMatchObject({ status: 409, code: 'CONFLICT' });
    });

    it('maps "record not found" to 404', () => {
      expect(toHttpFailure(prismaError('P2025'))).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    });

    it('maps an unreachable database to 503 with Retry-After, and reports it', () => {
      expect(toHttpFailure(prismaError('P1001', { kind: 'DatabaseNotReachable' }))).toMatchObject({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        headers: { 'Retry-After': '5' },
        unexpected: true,
      });
    });

    it('treats a CHECK violation as a bug: validation should have caught it', () => {
      const error = prismaError('P2039', { originalCode: '23514' });

      expect(toHttpFailure(error)).toMatchObject({
        status: 500,
        code: 'INTERNAL_ERROR',
        unexpected: true,
      });
    });

    it.each(['P2002', 'P2003', 'P2025', 'P1001', 'P2039'])(
      'never forwards the Prisma message for %s',
      (code) => {
        const failure = toHttpFailure(prismaError(code, { originalCode: '23514' }));

        expect(failure.message).not.toMatch(/invocation|\/srv\/app|\.ts/);
      },
    );
  });

  describe('anything else', () => {
    it.each([
      ['an Error', new Error('connect ECONNREFUSED 10.0.0.5:5432')],
      ['a TypeError', new TypeError("Cannot read properties of undefined (reading 'id')")],
      ['a string', 'boom'],
      ['null', null],
      ['undefined', undefined],
      [
        'an object that only looks like an AppError',
        { status: 418, code: 'TEAPOT', message: 'hi' },
      ],
    ])('turns %s into a generic 500 and reports it', (_label, error) => {
      expect(toHttpFailure(error)).toEqual({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side. Please try again.',
        headers: {},
        unexpected: true,
      });
    });
  });
});
