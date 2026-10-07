import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from '../../../src/lib/timeout.js';

afterEach(() => vi.useRealTimers());

describe('withTimeout', () => {
  it('resolves with the value when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve('done'), 1000, 'the lookup')).resolves.toBe('done');
  });

  it('rejects with the promise’s own error when it fails in time', async () => {
    const failure = new Error('connection refused');

    await expect(withTimeout(Promise.reject(failure), 1000, 'the lookup')).rejects.toBe(failure);
  });

  it('turns a rejection that is not an Error into one, keeping what was said', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const outcome = withTimeout(Promise.reject('just a string'), 1000, 'the lookup');

    await expect(outcome).rejects.toBeInstanceOf(Error);
    await expect(outcome).rejects.toThrow('just a string');
  });

  it('rejects after the limit, naming what was waited for and for how long', async () => {
    vi.useFakeTimers();
    const outcome = withTimeout(new Promise<never>(() => {}), 2000, 'Adding the alert job');
    const settled = expect(outcome).rejects.toThrow('Adding the alert job timed out after 2000 ms');

    await vi.advanceTimersByTimeAsync(1999);
    await vi.advanceTimersByTimeAsync(1);

    await settled;
  });

  it('does not reject before the limit', async () => {
    vi.useFakeTimers();
    let state = 'pending';
    void withTimeout(new Promise<never>(() => {}), 2000, 'x').catch(() => (state = 'rejected'));

    await vi.advanceTimersByTimeAsync(1999);

    expect(state).toBe('pending');
  });

  it('leaves no timer behind once the promise has settled', async () => {
    vi.useFakeTimers();

    await withTimeout(Promise.resolve(1), 60_000, 'x');
    await withTimeout(Promise.reject(new Error('no')), 60_000, 'x').catch(() => {});

    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the first outcome: a value that arrives after the limit changes nothing', async () => {
    vi.useFakeTimers();
    let resolveLate: (value: string) => void = () => {};
    const late = new Promise<string>((resolve) => (resolveLate = resolve));
    const outcome = withTimeout(late, 100, 'the slow call');
    const settled = expect(outcome).rejects.toThrow('timed out');

    await vi.advanceTimersByTimeAsync(100);
    resolveLate('too late');

    await settled;
  });
});
