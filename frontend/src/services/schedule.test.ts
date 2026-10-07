import { describe, expect, it, vi } from 'vitest';
import { newIdempotencyKey } from './schedule';

/** What the server accepts as an Idempotency-Key (docs/API_SPEC.md): 8 to 128 of these characters. */
const ACCEPTED = /^[A-Za-z0-9_-]{8,128}$/;

describe('newIdempotencyKey', () => {
  it('is a key the server accepts, and a different one each time', () => {
    const keys = Array.from({ length: 200 }, newIdempotencyKey);

    for (const key of keys) expect(key).toMatch(ACCEPTED);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('still makes one where `crypto.randomUUID` does not exist: a page served over plain http', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => real.getRandomValues(bytes),
    });

    const keys = Array.from({ length: 200 }, newIdempotencyKey);

    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{32}$/);
    for (const key of keys) expect(key).toMatch(ACCEPTED);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
