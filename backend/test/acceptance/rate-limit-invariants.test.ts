import { describe, expect, it } from 'vitest';
import { newId } from '../../src/lib/ids.js';
import type { GoDecision } from '../../src/modules/rate-limit/limiter.js';
import { acquireUntilReleased, sleep, useTestLimiters } from '../helpers/limiter.js';
import { useTestRedis } from '../helpers/redis.js';

/**
 * The limiter's guarantees, checked on runs nobody arranged.
 *
 * The other limiter tests each set up one situation and check one answer.
 * Here a seeded generator makes the situation: how many senders, how many
 * emails each, when each arrives, which of several connections asks. Whatever
 * it makes, the same five things must hold afterwards:
 *
 *   1. Every email is released, and released once.
 *   2. No window of any sender holds more sends than the limit.
 *   3. No two sends of a sender start closer together than the gap.
 *   4. A window's sends are numbered 1, 2, 3, ... with none repeated.
 *   5. "Limit reached" is said once in each window that reached it, by the
 *      send that reached it, and never in a window that did not.
 *
 * Two further runs give the emails of one sender different limits, as
 * different campaigns do, and check that each keeps to its own.
 *
 * The seeds are fixed, so a failure can be run again exactly. The windows are
 * a second or less: the script takes the length as a parameter and knows
 * nothing about hours.
 */
interface Scenario {
  seed: number;
  senders: number;
  emailsPerSender: number;
  limit: number;
  gapMs: number;
  windowMs: number;
  /** Connections asking at once, as separate worker processes would. */
  workers: number;
  /** Emails arrive spread over this long, at random; 0 is a backlog, all due at once. */
  arriveOverMs: number;
}

const SCENARIOS: Scenario[] = [
  // A backlog against a small limit: the limit decides everything.
  {
    seed: 11,
    senders: 1,
    emailsPerSender: 23,
    limit: 5,
    gapMs: 0,
    windowMs: 700,
    workers: 6,
    arriveOverMs: 0,
  },
  // A gap with a limit that is never reached: the gap decides everything.
  {
    seed: 23,
    senders: 2,
    emailsPerSender: 12,
    limit: 100,
    gapMs: 90,
    windowMs: 1000,
    workers: 5,
    arriveOverMs: 0,
  },
  // Both at once, several senders, emails trickling in while others wait.
  {
    seed: 37,
    senders: 3,
    emailsPerSender: 14,
    limit: 4,
    gapMs: 70,
    windowMs: 800,
    workers: 8,
    arriveOverMs: 900,
  },
  // A gap so long that a window cannot hold its limit.
  {
    seed: 41,
    senders: 2,
    emailsPerSender: 9,
    limit: 6,
    gapMs: 260,
    windowMs: 1000,
    workers: 4,
    arriveOverMs: 300,
  },
];

/** A small seeded generator (mulberry32): the same seed, the same run. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Release = GoDecision & { emailId: string; senderId: string };

describe('the limiter’s guarantees, on generated runs', () => {
  useTestRedis();
  const limiters = useTestLimiters();

  it.each(SCENARIOS)(
    'seed $seed: $senders sender(s) x $emailsPerSender emails, limit $limit per $windowMs ms, gap $gapMs ms, $workers connections',
    async (scenario) => {
      const next = random(scenario.seed);
      const connections = Array.from({ length: scenario.workers }, () =>
        limiters.create({ windowMs: scenario.windowMs }),
      );
      const senderIds = Array.from({ length: scenario.senders }, () => newId());
      const emails = senderIds.flatMap((senderId) =>
        Array.from({ length: scenario.emailsPerSender }, () => ({
          senderId,
          emailId: newId(),
          arrivesInMs: Math.floor(next() * scenario.arriveOverMs),
          connection: Math.floor(next() * connections.length),
        })),
      );

      const started = Date.now();
      const releases: Release[] = await Promise.all(
        emails.map(async (email) => {
          await sleep(email.arrivesInMs);
          const limiter = connections[email.connection];
          if (!limiter) throw new Error('no such connection');
          const release = await acquireUntilReleased(limiter, {
            senderId: email.senderId,
            emailId: email.emailId,
            limit: scenario.limit,
            gapMs: scenario.gapMs,
          });
          return { ...release, senderId: email.senderId };
        }),
      );
      const took = Date.now() - started;

      // 1. Every email is released, and released once.
      expect(releases).toHaveLength(emails.length);
      expect(new Set(releases.map((release) => release.emailId))).toEqual(
        new Set(emails.map((email) => email.emailId)),
      );

      for (const senderId of senderIds) {
        const own = releases
          .filter((release) => release.senderId === senderId)
          .sort((a, b) => a.releasedAt - b.releasedAt);
        expect(own).toHaveLength(scenario.emailsPerSender);

        const windows = new Map<number, Release[]>();
        for (const release of own) {
          windows.set(release.windowStart, [...(windows.get(release.windowStart) ?? []), release]);
        }

        for (const [windowStart, inWindow] of windows) {
          // 2. No window holds more than the limit.
          expect(inWindow.length, `window ${windowStart}`).toBeLessThanOrEqual(scenario.limit);
          // And each send is counted in the window it starts in.
          for (const release of inWindow) {
            expect(windowStart % scenario.windowMs).toBe(0);
            expect(release.releasedAt).toBeGreaterThanOrEqual(windowStart);
            expect(release.releasedAt).toBeLessThan(windowStart + scenario.windowMs);
            expect(release.windowEnd).toBe(windowStart + scenario.windowMs);
          }
          // 4. Numbered 1..n, none repeated.
          expect(inWindow.map((release) => release.sentInWindow).sort((a, b) => a - b)).toEqual(
            inWindow.map((_, index) => index + 1),
          );
          // 5. "Limit reached" once where it was reached, by the send that reached it.
          const said = inWindow.filter((release) => release.limitReached);
          if (inWindow.length === scenario.limit) {
            expect(said.map((release) => release.sentInWindow)).toEqual([scenario.limit]);
          } else {
            expect(said).toEqual([]);
          }
        }

        // 3. No two sends closer than the gap, on the clock the limiter measures with.
        const gaps = own
          .slice(1)
          .map((release, i) => release.releasedAt - (own[i]?.releasedAt ?? 0));
        expect(Math.min(...gaps, Number.POSITIVE_INFINITY)).toBeGreaterThanOrEqual(scenario.gapMs);
      }

      // And it is not slow about it: no longer than the windows the limit needs, or the
      // time the gaps add up to, whichever is more, with room for the arrivals and two windows.
      const windowsNeeded = Math.ceil(scenario.emailsPerSender / scenario.limit);
      const bound =
        Math.max(windowsNeeded * scenario.windowMs, scenario.emailsPerSender * scenario.gapMs) +
        scenario.arriveOverMs +
        2 * scenario.windowMs;
      expect(took).toBeLessThan(bound);
    },
    30_000,
  );

  it.each([53, 67])(
    'seed %i: emails of one sender with different limits each keep to their own, and the limit is announced once a window',
    async (seed) => {
      // One sender, three campaigns with limits of 2, 4, and 6: an email's limit
      // is its campaign's, counted against everything the sender has sent.
      const next = random(seed);
      const windowMs = 500;
      const connections = Array.from({ length: 6 }, () => limiters.create({ windowMs }));
      const senderId = newId();
      const emails = Array.from({ length: 24 }, () => ({
        emailId: newId(),
        limit: [2, 4, 6][Math.floor(next() * 3)] ?? 6,
        arrivesInMs: Math.floor(next() * 400),
        connection: Math.floor(next() * connections.length),
      }));

      const releases = await Promise.all(
        emails.map(async (email) => {
          await sleep(email.arrivesInMs);
          const limiter = connections[email.connection];
          if (!limiter) throw new Error('no such connection');
          const release = await acquireUntilReleased(limiter, {
            senderId,
            emailId: email.emailId,
            limit: email.limit,
            gapMs: 0,
          });
          return { ...release, limit: email.limit };
        }),
      );

      expect(new Set(releases.map((release) => release.emailId)).size).toBe(emails.length);
      const windows = new Map<number, typeof releases>();
      for (const release of releases) {
        windows.set(release.windowStart, [...(windows.get(release.windowStart) ?? []), release]);
      }
      for (const [windowStart, inWindow] of windows) {
        // No email went out as a send its own limit does not allow.
        for (const release of inWindow) {
          expect(release.sentInWindow, `window ${windowStart}`).toBeLessThanOrEqual(release.limit);
        }
        // So no window holds more than the loosest limit.
        expect(inWindow.length).toBeLessThanOrEqual(6);
        expect(inWindow.map((release) => release.sentInWindow).sort((a, b) => a - b)).toEqual(
          inWindow.map((_, index) => index + 1),
        );
        // One announcement for a window, however many limits were reached in it.
        expect(inWindow.filter((release) => release.limitReached).length).toBeLessThanOrEqual(1);
      }
      // And in some window a limit was reached and said so: the run is not vacuous.
      expect(releases.some((release) => release.limitReached)).toBe(true);
    },
    30_000,
  );

  it('uses every place a window has when emails are waiting for it', async () => {
    // The guarantees above are all "never more than". This is the other side:
    // the limiter does not hold emails back that it could have released.
    const windowMs = 600;
    const limit = 4;
    const limiter = limiters.create({ windowMs });
    const senderId = newId();

    const releases = await Promise.all(
      Array.from({ length: 13 }, () =>
        acquireUntilReleased(limiter, { senderId, emailId: newId(), limit, gapMs: 0 }),
      ),
    );

    const counts = new Map<number, number>();
    for (const release of releases) {
      counts.set(release.windowStart, (counts.get(release.windowStart) ?? 0) + 1);
    }
    const perWindow = [...counts.entries()].sort(([a], [b]) => a - b).map(([, count]) => count);
    // 13 at 4 a window: full windows, then the rest. The first window may be
    // partly gone when the run starts, but what it had, it gave.
    expect(perWindow.reduce((sum, count) => sum + count, 0)).toBe(13);
    expect(perWindow.slice(0, -1).every((count) => count === limit)).toBe(true);
    expect(perWindow.length).toBe(4);
  });
});
