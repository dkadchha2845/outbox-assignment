import { describe, expect, it } from 'vitest';
import { planCampaign, planSendTimes } from '../../../src/modules/campaigns/planner.js';

const START = new Date('2026-10-06T10:00:00.000Z');
const iso = (dates: Date[]) => dates.map((date) => date.toISOString());

describe('planSendTimes', () => {
  it('spaces emails by the delay, starting at the start time', () => {
    expect(iso(planSendTimes(START, 120_000, 4))).toEqual([
      '2026-10-06T10:00:00.000Z',
      '2026-10-06T10:02:00.000Z',
      '2026-10-06T10:04:00.000Z',
      '2026-10-06T10:06:00.000Z',
    ]);
  });

  it('gives every email the start time when the delay is zero', () => {
    expect(new Set(iso(planSendTimes(START, 0, 5)))).toEqual(new Set([START.toISOString()]));
  });

  it('keeps millisecond precision', () => {
    expect(iso(planSendTimes(START, 1500, 3))).toEqual([
      '2026-10-06T10:00:00.000Z',
      '2026-10-06T10:00:01.500Z',
      '2026-10-06T10:00:03.000Z',
    ]);
  });

  it('returns nothing for a count of zero and one time for a count of one', () => {
    expect(planSendTimes(START, 2000, 0)).toEqual([]);
    expect(iso(planSendTimes(START, 2000, 1))).toEqual([START.toISOString()]);
  });

  it('is strictly increasing for any positive delay, so emails come due in order', () => {
    const times = planSendTimes(START, 2000, 10_000).map((date) => date.getTime());

    expect(times.every((time, i) => i === 0 || time - (times[i - 1] ?? 0) === 2000)).toBe(true);
    expect(times.at(-1)).toBe(START.getTime() + 9999 * 2000);
  });

  it("does not apply the hourly limit: that is the rate limiter's job at send time", () => {
    // 300 emails two seconds apart all fall inside ten minutes, whatever the limit is.
    const times = planSendTimes(START, 2000, 300);

    expect((times.at(-1)?.getTime() ?? 0) - START.getTime()).toBe(598_000);
  });

  it('crosses midnight and month ends by plain arithmetic on the instant', () => {
    const times = planSendTimes(new Date('2026-10-31T23:59:59.000Z'), 1000, 3);

    expect(iso(times)).toEqual([
      '2026-10-31T23:59:59.000Z',
      '2026-11-01T00:00:00.000Z',
      '2026-11-01T00:00:01.000Z',
    ]);
  });

  it('does not change the date it was given', () => {
    const start = new Date(START);

    planSendTimes(start, 5000, 3);

    expect(start).toEqual(START);
  });

  it.each([
    ['a negative count', START, 1000, -1],
    ['a fractional count', START, 1000, 2.5],
    ['a negative delay', START, -1, 3],
    ['a fractional delay', START, 0.5, 3],
    ['an invalid date', new Date('nope'), 1000, 3],
  ])('rejects %s', (_label, start, delay, count) => {
    expect(() => planSendTimes(start, delay, count)).toThrow(RangeError);
  });
});

describe('planCampaign', () => {
  it('pairs each recipient with its position and its time, in the order given', () => {
    const plan = planCampaign({
      startAt: START,
      delayMs: 2000,
      recipients: ['c@example.com', 'a@example.com', 'b@example.com'],
    });

    expect(plan).toEqual([
      {
        recipient: 'c@example.com',
        sequence: 0,
        scheduledAt: new Date('2026-10-06T10:00:00.000Z'),
      },
      {
        recipient: 'a@example.com',
        sequence: 1,
        scheduledAt: new Date('2026-10-06T10:00:02.000Z'),
      },
      {
        recipient: 'b@example.com',
        sequence: 2,
        scheduledAt: new Date('2026-10-06T10:00:04.000Z'),
      },
    ]);
  });

  it('returns nothing for no recipients', () => {
    expect(planCampaign({ startAt: START, delayMs: 2000, recipients: [] })).toEqual([]);
  });
});
