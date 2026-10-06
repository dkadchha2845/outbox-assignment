import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Compares two secrets in time that does not depend on where they first
 * differ, so an attacker cannot recover a secret one character at a time by
 * measuring response times.
 *
 * Both values are hashed first, which also makes the comparison independent of
 * their lengths.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
