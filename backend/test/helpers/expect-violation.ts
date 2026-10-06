import { expect } from 'vitest';
import {
  databaseErrorKind,
  violatedConstraint,
  type DatabaseErrorKind,
} from '../../src/db/errors.js';

/**
 * Asserts that a write was rejected by PostgreSQL itself, by the named
 * constraint. Checking the name matters: a test that only expects "some error"
 * would still pass if the row were rejected for an unrelated reason.
 */
export async function expectViolation(
  action: Promise<unknown>,
  kind: Extract<DatabaseErrorKind, 'check' | 'unique' | 'foreign-key'>,
  constraint: string,
): Promise<void> {
  const error: unknown = await action.then(
    () => undefined,
    (reason: unknown) => reason,
  );

  expect(error, `expected ${constraint} to reject the write, but it succeeded`).toBeDefined();
  expect(databaseErrorKind(error)).toBe(kind);
  expect(violatedConstraint(error)).toBe(constraint);
}
