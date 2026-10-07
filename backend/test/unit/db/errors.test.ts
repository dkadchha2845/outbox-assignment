import { describe, expect, it } from 'vitest';
import { databaseErrorKind, violatedConstraint } from '../../../src/db/errors.js';

/** An error shaped as Prisma's are, with the driver adapter's cause where there is one. */
const prismaError = (
  code: string | undefined,
  cause?: {
    kind?: string;
    originalCode?: string;
    originalMessage?: string;
    constraint?: { index?: string };
  },
  name = 'PrismaClientKnownRequestError',
) => ({
  name,
  ...(code === undefined ? {} : { code }),
  // What a client must never be shown: a source path and a code excerpt.
  message:
    'Invalid `prisma.email.create()` invocation in /app/src/modules/emails/email.repository.ts:42:7',
  ...(cause ? { meta: { driverAdapterError: { cause } } } : {}),
});

describe('databaseErrorKind', () => {
  it.each([
    ['unique', prismaError('P2002')],
    ['unique', prismaError(undefined, { originalCode: '23505' })],
    ['foreign-key', prismaError('P2003')],
    ['foreign-key', prismaError(undefined, { originalCode: '23503' })],
    ['check', prismaError(undefined, { originalCode: '23514' })],
    ['not-found', prismaError('P2025')],
    ['unreachable', prismaError('P1001')],
    ['unreachable', prismaError('P1002')],
    ['unreachable', prismaError('P1008')],
    ['unreachable', prismaError('P1017')],
    ['unreachable', prismaError(undefined, { kind: 'DatabaseNotReachable' })],
    ['unreachable', prismaError(undefined, { kind: 'ConnectionClosed' })],
    ['unreachable', prismaError(undefined, { kind: 'SocketTimeout' })],
    ['unreachable', prismaError(undefined, { kind: 'TooManyConnections' })],
    ['unreachable', prismaError('P1001', undefined, 'PrismaClientInitializationError')],
  ] as const)('is %s for %j', (kind, error) => {
    expect(databaseErrorKind(error)).toBe(kind);
  });

  it('goes by the code and the driver’s cause, never by the message', () => {
    const misleading = {
      ...prismaError('P2003'),
      message: 'Unique constraint failed on the fields: (`email`)',
    };

    expect(databaseErrorKind(misleading)).toBe('foreign-key');
  });

  it.each([
    ['a Prisma error of a kind nothing reacts to', prismaError('P2034')],
    ['a Prisma error with no code and no cause', prismaError(undefined)],
    ['an ordinary Error', new Error('Unique constraint failed')],
    [
      'an error from elsewhere that happens to carry the same code',
      { name: 'RedisError', code: 'P2002' },
    ],
    ['an object with no name', { code: 'P2002' }],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'P2002'],
    ['a number', 23505],
  ])('is null for %s', (_label, error) => {
    expect(databaseErrorKind(error)).toBeNull();
  });
});

describe('violatedConstraint', () => {
  it('is the constraint the driver names', () => {
    const error = prismaError('P2002', {
      originalCode: '23505',
      constraint: { index: 'emails_campaign_id_recipient_key' },
    });

    expect(violatedConstraint(error)).toBe('emails_campaign_id_recipient_key');
  });

  it('is read from PostgreSQL’s message where the driver gives no name, as for a CHECK', () => {
    const error = prismaError(undefined, {
      originalCode: '23514',
      originalMessage:
        'new row for relation "emails" violates check constraint "emails_bull_job_id_matches_id"',
    });

    expect(violatedConstraint(error)).toBe('emails_bull_job_id_matches_id');
  });

  it('prefers the driver’s name to the message', () => {
    const error = prismaError('P2002', {
      constraint: { index: 'from_the_driver' },
      originalMessage: 'violates unique constraint "from_the_message"',
    });

    expect(violatedConstraint(error)).toBe('from_the_driver');
  });

  it.each([
    ['an error with no cause', prismaError('P2002')],
    ['a cause that names nothing', prismaError('P2002', { originalMessage: 'connection reset' })],
    ['an ordinary Error', new Error('violates check constraint "x"')],
    ['null', null],
  ])('is null for %s', (_label, error) => {
    expect(violatedConstraint(error)).toBeNull();
  });
});
