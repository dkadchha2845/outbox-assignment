import { expect } from 'vitest';
import type { ErrorEnvelope, SuccessEnvelope } from '../../src/http/envelope.js';

interface HasBody {
  body: unknown;
}

/** The `error` object of a response, after asserting it is an error envelope. */
export function errorOf(response: HasBody): ErrorEnvelope['error'] {
  const body = response.body as Partial<ErrorEnvelope>;
  expect(body.success, 'expected an error envelope').toBe(false);
  expect(body.error, 'expected an error envelope').toBeDefined();
  return body.error as ErrorEnvelope['error'];
}

/** The `data` of a response, after asserting it is a success envelope. */
export function dataOf<T = unknown>(response: HasBody): T {
  const body = response.body as Partial<SuccessEnvelope<T>>;
  expect(body.success, 'expected a success envelope').toBe(true);
  return body.data as T;
}
