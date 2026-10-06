import { expect } from 'vitest';

/** PostgreSQL SQLSTATE codes for the integrity errors the tests provoke. */
const SQLSTATE = {
  check: '23514',
  unique: '23505',
  'foreign-key': '23503',
} as const;

type ViolationKind = keyof typeof SQLSTATE;

interface DriverError {
  originalCode?: string;
  originalMessage?: string;
}

function driverErrorOf(error: unknown): DriverError {
  const meta = (error as { meta?: { driverAdapterError?: { cause?: DriverError } } }).meta;
  return meta?.driverAdapterError?.cause ?? {};
}

/**
 * Asserts that a write was rejected by PostgreSQL itself, by the named
 * constraint. Checking the name matters: a test that only expects "some error"
 * would still pass if the row were rejected for an unrelated reason.
 */
export async function expectViolation(
  action: Promise<unknown>,
  kind: ViolationKind,
  constraint: string,
): Promise<void> {
  const error: unknown = await action.then(
    () => undefined,
    (reason: unknown) => reason,
  );

  expect(error, `expected ${constraint} to reject the write, but it succeeded`).toBeDefined();

  const driverError = driverErrorOf(error);
  expect(driverError.originalCode).toBe(SQLSTATE[kind]);
  expect(driverError.originalMessage).toContain(`"${constraint}"`);
}
