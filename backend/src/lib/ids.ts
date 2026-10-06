import { v7 as uuidv7 } from 'uuid';

/**
 * A new primary key. UUID v7 starts with a millisecond timestamp, so keys
 * generated later sort later and inserts append to the end of the index.
 *
 * Prisma generates the same kind of ID by default. This function exists for the
 * cases where a row's ID must be known before the row is inserted, such as an
 * email whose queue job ID is derived from it.
 */
export function newId(): string {
  return uuidv7();
}
