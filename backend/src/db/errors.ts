/**
 * Classifies errors that come out of Prisma and the `pg` driver adapter, so
 * callers can react to "that row already exists" or "the database is down"
 * without matching on message text.
 *
 * Prisma's own messages must never be shown to a client: they contain source
 * file paths and code excerpts.
 */

export type DatabaseErrorKind = 'unique' | 'foreign-key' | 'check' | 'not-found' | 'unreachable';

interface DriverCause {
  kind?: string;
  /** PostgreSQL SQLSTATE. */
  originalCode?: string;
  originalMessage?: string;
  constraint?: { index?: string };
}

interface PrismaLikeError {
  name?: string;
  code?: string;
  meta?: { driverAdapterError?: { cause?: DriverCause } };
}

const UNREACHABLE_PRISMA_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017']);
const UNREACHABLE_DRIVER_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
  'TooManyConnections',
]);

function driverCauseOf(error: unknown): DriverCause {
  return (error as PrismaLikeError | null)?.meta?.driverAdapterError?.cause ?? {};
}

export function databaseErrorKind(error: unknown): DatabaseErrorKind | null {
  if (typeof error !== 'object' || error === null) return null;
  const { name, code } = error as PrismaLikeError;
  if (!name?.startsWith('PrismaClient')) return null;

  const cause = driverCauseOf(error);

  if (code === 'P2002' || cause.originalCode === '23505') return 'unique';
  if (code === 'P2003' || cause.originalCode === '23503') return 'foreign-key';
  if (cause.originalCode === '23514') return 'check';
  if (code === 'P2025') return 'not-found';
  if (
    (code !== undefined && UNREACHABLE_PRISMA_CODES.has(code)) ||
    (cause.kind !== undefined && UNREACHABLE_DRIVER_KINDS.has(cause.kind))
  ) {
    return 'unreachable';
  }
  return null;
}

/** The name of the constraint a write violated, when PostgreSQL reported one. */
export function violatedConstraint(error: unknown): string | null {
  const cause = driverCauseOf(error);
  if (cause.constraint?.index) return cause.constraint.index;
  return /constraint "([^"]+)"/.exec(cause.originalMessage ?? '')?.[1] ?? null;
}
