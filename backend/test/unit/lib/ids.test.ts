import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newId', () => {
  it('is a version 7 UUID, in the lowercase form PostgreSQL stores', () => {
    expect(newId()).toMatch(UUID_V7);
  });

  it('does not repeat', () => {
    const ids = Array.from({ length: 10_000 }, newId);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('carries the time it was made, so that later IDs sort later', async () => {
    const before = Date.now();
    const first = newId();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = newId();

    // The first 48 bits are a millisecond timestamp.
    const millis = (id: string): number => parseInt(id.replace(/-/g, '').slice(0, 12), 16);
    expect(millis(first)).toBeGreaterThanOrEqual(before);
    expect(millis(first)).toBeLessThanOrEqual(Date.now());
    expect(first < second).toBe(true);
  });
});
