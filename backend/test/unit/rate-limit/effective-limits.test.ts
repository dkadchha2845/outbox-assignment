import { describe, expect, it } from 'vitest';
import { emailLimits, senderLimits } from '../../../src/modules/rate-limit/effective-limits.js';

const system = { maxPerWindow: 200, minDelayMs: 2000 };
const unset = { hourlyLimit: null, minDelayMs: null };

describe('senderLimits', () => {
  it('falls back to the system limits when the sender has none of its own', () => {
    expect(senderLimits(system, unset)).toEqual({ hourlyLimit: 200, minDelayMs: 2000 });
  });

  it('lets a sender be stricter than the system', () => {
    expect(senderLimits(system, { hourlyLimit: 50, minDelayMs: 5000 })).toEqual({
      hourlyLimit: 50,
      minDelayMs: 5000,
    });
  });

  it('never lets a sender be looser than the system, even if a stored value says so', () => {
    // Stored before the system limits were tightened, for example.
    expect(senderLimits(system, { hourlyLimit: 10_000, minDelayMs: 0 })).toEqual({
      hourlyLimit: 200,
      minDelayMs: 2000,
    });
  });

  it('treats each limit independently', () => {
    expect(senderLimits(system, { hourlyLimit: 50, minDelayMs: null })).toEqual({
      hourlyLimit: 50,
      minDelayMs: 2000,
    });
  });
});

describe('emailLimits', () => {
  it.each([
    ['campaign stricter than sender', unset, { hourlyLimit: 3, delayMs: 10_000 }, 3, 10_000],
    [
      'sender stricter than campaign',
      { hourlyLimit: 50, minDelayMs: 5000 },
      { hourlyLimit: 100, delayMs: 3000 },
      50,
      5000,
    ],
    [
      'campaign asks for more than the system allows',
      unset,
      { hourlyLimit: 5000, delayMs: 0 },
      200,
      2000,
    ],
    [
      'a mix: limit from the campaign, gap from the sender',
      { hourlyLimit: 100, minDelayMs: 8000 },
      { hourlyLimit: 20, delayMs: 2000 },
      20,
      8000,
    ],
  ])('%s', (_label, sender, campaign, hourlyLimit, minDelayMs) => {
    expect(emailLimits(system, sender, campaign)).toEqual({ hourlyLimit, minDelayMs });
  });

  it('follows the system limits when they change, without touching stored rows', () => {
    const campaign = { hourlyLimit: 150, delayMs: 1000 };

    expect(emailLimits({ maxPerWindow: 100, minDelayMs: 4000 }, unset, campaign)).toEqual({
      hourlyLimit: 100,
      minDelayMs: 4000,
    });
  });
});
