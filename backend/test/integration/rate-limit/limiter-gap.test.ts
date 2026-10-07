import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import {
  INLINE_WAIT_MAX_MS,
  LATE_GRACE_MS,
  senderKeyPrefix,
  type GoDecision,
} from '../../../src/modules/rate-limit/limiter.js';
import {
  acquireUntilReleased,
  atStartOfNextWindow,
  perWindow,
  redisNow,
  sleep,
  useTestLimiters,
} from '../../helpers/limiter.js';
import { useTestRedis } from '../../helpers/redis.js';

/**
 * The minimum gap between two sends of one sender, against a real Redis, with
 * each caller on its own connection.
 *
 * "When a send starts" is the time the limiter released it for, on Redis's
 * clock. That is what the gap is measured between, and it is exact: the tests
 * below assert `>= gap`, with no tolerance.
 */

const HOUR_MS = 3_600_000;

/** The time between each release and the one before it, in release order. */
const gapsBetween = (releases: { releasedAt: number }[]): number[] => {
  const times = releases.map((release) => release.releasedAt).sort((a, b) => a - b);
  return times.slice(1).map((time, i) => time - (times[i] ?? 0));
};

describe('the send limiter: the gap between sends', () => {
  const redis = useTestRedis();
  const limiters = useTestLimiters();

  describe('one after another', () => {
    it('lets the first email go at once', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });

      const first = await limiter.acquire({
        senderId: newId(),
        emailId: newId(),
        limit: 10,
        gapMs: 2000,
      });

      expect(first).toMatchObject({ kind: 'go', startInMs: 0 });
    });

    it('tells the second to wait exactly until a gap after the first started', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 2000 });
      if (first.kind !== 'go') throw new Error('expected go');

      const second = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 2000 });

      expect(second).toMatchObject({ kind: 'wait', deferredByLimit: false });
      if (second.kind !== 'wait') throw new Error('expected wait');
      expect(second.until).toBe(first.releasedAt + 2000);
      expect(second.waitMs).toBeGreaterThan(1900);
      expect(second.waitMs).toBeLessThanOrEqual(2000);
    });

    it('serves a short remainder as part of "go", so the gap is exact and nothing is given away', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 300;
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs });
      if (first.kind !== 'go') throw new Error('expected go');

      await sleep(100);
      const second = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs });

      // About 200 ms of the gap remain: "go, starting in 200 ms".
      expect(second.kind).toBe('go');
      if (second.kind !== 'go') throw new Error('expected go');
      expect(second.releasedAt).toBe(first.releasedAt + gapMs);
      expect(second.startInMs).toBeGreaterThan(100);
      expect(second.startInMs).toBeLessThanOrEqual(gapMs);
      expect(second.startInMs).toBeLessThanOrEqual(INLINE_WAIT_MAX_MS);
    });

    it('lets an email go at once when a gap or more has already passed', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 200 });

      await sleep(260);
      const second = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 200 });

      expect(second).toMatchObject({ kind: 'go', startInMs: 0 });
    });

    it('keeps senders apart: one sender sending does not delay another', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      await limiter.acquire({ senderId: newId(), emailId: newId(), limit: 10, gapMs: 5000 });

      const other = await limiter.acquire({
        senderId: newId(),
        emailId: newId(),
        limit: 10,
        gapMs: 5000,
      });

      expect(other).toMatchObject({ kind: 'go', startInMs: 0 });
    });
  });

  describe('many at once', () => {
    it('gives emails that arrive together different times, a gap apart, in the order they asked', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 2000;

      const decisions = [];
      for (let i = 0; i < 6; i += 1) {
        decisions.push(await limiter.acquire({ senderId, emailId: newId(), limit: 100, gapMs }));
      }

      const first = decisions[0];
      if (first?.kind !== 'go') throw new Error('expected go');
      const times = decisions.map((d) => (d.kind === 'go' ? d.releasedAt : d.until));
      expect(times.map((time) => time - first.releasedAt)).toEqual([
        0, 2000, 4000, 6000, 8000, 10_000,
      ]);
    });

    it.each([
      ['shorter than the inline wait', 120],
      ['longer than the inline wait', 700],
    ])(
      'releases twelve emails from four racing connections at least a gap apart (gap %s)',
      async (_name, gapMs) => {
        const connections = Array.from({ length: 4 }, () => limiters.create({ windowMs: HOUR_MS }));
        const senderId = newId();

        const releases = await Promise.all(
          Array.from({ length: 12 }, (_, i) =>
            acquireUntilReleased(connections[i % 4]!, {
              senderId,
              emailId: newId(),
              limit: 100,
              gapMs,
            }),
          ),
        );

        const gaps = gapsBetween(releases);
        expect(gaps).toHaveLength(11);
        // Never less than the gap. Not approximately: never.
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(gapMs);
        // And not wastefully more: the twelve took eleven gaps, give or take scheduling.
        const span =
          Math.max(...releases.map((r) => r.releasedAt)) -
          Math.min(...releases.map((r) => r.releasedAt));
        expect(span).toBeLessThan(11 * gapMs + 1500);
        // Each email asked once, or twice if it had to come back. Nobody was kept retrying.
        expect(Math.max(...releases.map((release) => release.asked))).toBeLessThanOrEqual(3);
      },
      30_000,
    );

    it('holds the gap from the real time of each send, not from where it was supposed to be', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      // Longer than the inline wait, so the second and third are told to come back.
      const gapMs = 900;
      const ask = (emailId: string) => limiter.acquire({ senderId, emailId, limit: 100, gapMs });
      const [a, b, c] = [newId(), newId(), newId()];
      // a goes now; b is kept a place a gap later; c two gaps later.
      const first = await ask(a);
      const toldB = await ask(b);
      const toldC = await ask(c);
      if (first.kind !== 'go' || toldB.kind !== 'wait' || toldC.kind !== 'wait') {
        throw new Error('unexpected decisions');
      }
      expect(toldC.until - toldB.until).toBe(gapMs);

      // b turns up 300 ms late for its place, and is released then.
      await sleep(toldB.waitMs + 300);
      const late = await ask(b);
      // c turns up on time for its own place, which is now only 600 ms after b's real send.
      await sleep(gapMs - 300);
      const next = await ask(c);

      if (late.kind !== 'go' || next.kind !== 'go') throw new Error('expected both to go');
      expect(late.releasedAt).toBeGreaterThanOrEqual(toldB.until + 300);
      // c is not released at its place. It starts a full gap after b really started.
      expect(next.releasedAt).toBe(late.releasedAt + gapMs);
      expect(next.startInMs).toBeGreaterThan(200);
      expect(next.startInMs).toBeLessThanOrEqual(INLINE_WAIT_MAX_MS);
    });
  });

  describe('order', () => {
    it('does not let a new arrival be released ahead of an email that is still waiting for its place', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 600;
      const ask = (emailId: string) => limiter.acquire({ senderId, emailId, limit: 100, gapMs });
      const [a, b, c] = [newId(), newId(), newId()];
      const first = await ask(a);
      // b is told to come back in 600 ms.
      const toldB = await ask(b);
      if (first.kind !== 'go' || toldB.kind !== 'wait') throw new Error('unexpected decisions');

      // b is a little late. Meanwhile c arrives, and its place, one gap after
      // b's, happens to be less than half a second away.
      await sleep(toldB.waitMs + 200);
      const toldC = await ask(c);
      // It must not be told "go, starting in 400 ms": that would settle the
      // sender's next send for a time after b's place, before b has come back.
      expect(toldC).toMatchObject({ kind: 'wait', until: toldB.until + gapMs });

      const released = [
        await acquireUntilReleased(limiter, { senderId, emailId: b, limit: 100, gapMs }),
        await acquireUntilReleased(limiter, { senderId, emailId: c, limit: 100, gapMs }),
      ];
      expect(released[1]!.releasedAt - released[0]!.releasedAt).toBeGreaterThanOrEqual(gapMs);
    });

    it('releases emails in the order of their places when several come back together', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 700;
      const emailIds = Array.from({ length: 5 }, () => newId());
      const request = (emailId: string) => ({ senderId, emailId, limit: 100, gapMs });
      // Asked for in order: the first goes, the rest are kept places a gap apart.
      for (const emailId of emailIds) await limiter.acquire(request(emailId));

      // Each then comes back at its own time, on its own.
      const releases = await Promise.all(
        emailIds.slice(1).map((emailId) => acquireUntilReleased(limiter, request(emailId))),
      );

      const order = [...releases].sort((x, y) => x.releasedAt - y.releasedAt).map((r) => r.emailId);
      expect(order).toEqual(emailIds.slice(1));
    }, 20_000);
  });

  describe('coming back for a place', () => {
    it('gives the same place to an email that asks again while it waits', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 3000 });
      const emailId = newId();

      const asked = [];
      for (let i = 0; i < 3; i += 1) {
        asked.push(await limiter.acquire({ senderId, emailId, limit: 10, gapMs: 3000 }));
      }
      const another = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 3000 });

      const untils = asked.map((d) => (d.kind === 'wait' ? d.until : -1));
      expect(new Set(untils).size).toBe(1);
      // The next email is one gap after it, not three: asking again took no extra place.
      expect(another.kind === 'wait' && another.until).toBe((untils[0] ?? 0) + 3000);
    });

    it('lets an email that is a moment early go, starting when its place comes', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 900;
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs });
      const emailId = newId();
      const told = await limiter.acquire({ senderId, emailId, limit: 10, gapMs });
      if (first.kind !== 'go' || told.kind !== 'wait') throw new Error('unexpected');

      // Woken 300 ms early, as by a worker whose clock runs a little ahead.
      await sleep(told.waitMs - 300);
      const early = await limiter.acquire({ senderId, emailId, limit: 10, gapMs });

      // Not told to wait a second time. The remainder is part of "go".
      expect(early.kind).toBe('go');
      if (early.kind !== 'go') throw new Error('expected go');
      expect(early.releasedAt).toBe(first.releasedAt + gapMs);
      expect(early.startInMs).toBeGreaterThan(150);
      expect(early.startInMs).toBeLessThanOrEqual(INLINE_WAIT_MAX_MS);
    });

    it('tells an email that is far too early to wait, for the time that is left', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs: 5000 });
      const emailId = newId();
      const told = await limiter.acquire({ senderId, emailId, limit: 10, gapMs: 5000 });

      await sleep(1000);
      const again = await limiter.acquire({ senderId, emailId, limit: 10, gapMs: 5000 });

      if (told.kind !== 'wait' || again.kind !== 'wait') throw new Error('expected wait');
      expect(again.until).toBe(told.until);
      expect(again.waitMs).toBeLessThan(told.waitMs - 900);
    });
  });

  describe('a backlog: many emails overdue at the same moment', () => {
    it('is released a gap apart, each email delayed once, not all told the same time', async () => {
      const connections = Array.from({ length: 3 }, () => limiters.create({ windowMs: HOUR_MS }));
      const senderId = newId();
      const gapMs = 700;
      const emailIds = Array.from({ length: 10 }, () => newId());
      const request = (emailId: string) => ({ senderId, emailId, limit: 100, gapMs });
      // Each is kept a place, a gap apart, over the next seven seconds.
      for (const emailId of emailIds) await connections[0]!.acquire(request(emailId));

      // Nobody comes for them. Everything is overdue by more than a gap and the grace.
      await sleep(10 * gapMs + gapMs + LATE_GRACE_MS + 200);
      const asks = { count: 0 };
      const releases = await Promise.all(
        emailIds.map(async (emailId, i) => {
          const limiter = connections[i % 3]!;
          for (;;) {
            asks.count += 1;
            const decision = await limiter.acquire(request(emailId));
            if (decision.kind === 'go') {
              await sleep(decision.startInMs);
              return decision;
            }
            await sleep(decision.waitMs);
          }
        }),
      );

      // Paced, not burst.
      expect(Math.min(...gapsBetween(releases))).toBeGreaterThanOrEqual(gapMs);
      // Ten emails needed about twenty questions (one to be told when, one to
      // go), not the fifty-five a "try again in a gap" scheme would take.
      expect(asks.count).toBeLessThanOrEqual(22);
    }, 40_000);
  });

  describe('together with the limit per window', () => {
    it('holds both: no window above the limit, and no two sends closer than the gap, across window edges too', async () => {
      const WINDOW_MS = 1000;
      const connections = Array.from({ length: 3 }, () => limiters.create({ windowMs: WINDOW_MS }));
      const senderId = newId();
      const gapMs = 150;
      await atStartOfNextWindow(redis, WINDOW_MS);

      const releases = await Promise.all(
        Array.from({ length: 14 }, (_, i) =>
          acquireUntilReleased(connections[i % 3]!, {
            senderId,
            emailId: newId(),
            limit: 4,
            gapMs,
          }),
        ),
      );

      expect(perWindow(releases)).toEqual([4, 4, 4, 2]);
      expect(Math.min(...gapsBetween(releases))).toBeGreaterThanOrEqual(gapMs);
      // Each send was counted in the window it started in.
      for (const release of releases) {
        expect(release.windowStart).toBe(release.releasedAt - (release.releasedAt % WINDOW_MS));
      }
    }, 30_000);

    it('counts a send in the window it starts in, when it is asked for just before the edge', async () => {
      const WINDOW_MS = 1000;
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      const gapMs = 400;
      const ask = () => limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs });
      const windowStart = await atStartOfNextWindow(redis, WINDOW_MS);
      const first = await ask();
      // Late in the same window, two more ask one right after the other.
      await sleep(750);
      const second = await ask();
      const third = await ask();

      if (first.kind !== 'go' || second.kind !== 'go' || third.kind !== 'go') {
        throw new Error('expected all three to go');
      }
      // The window has had its two. The third starts a gap after the second,
      // which is in the next window, and that is where it is counted.
      expect(second).toMatchObject({ windowStart, sentInWindow: 2 });
      expect(third.releasedAt).toBe(second.releasedAt + gapMs);
      expect(third.releasedAt).toBeGreaterThanOrEqual(windowStart + WINDOW_MS);
      expect(third).toMatchObject({ windowStart: windowStart + WINDOW_MS, sentInWindow: 1 });
    });

    it('fits fewer than the limit into a window when the gap leaves no time for more', async () => {
      const WINDOW_MS = 1000;
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      // The limit allows ten a second; a 400 ms gap allows three.
      const gapMs = 400;
      await atStartOfNextWindow(redis, WINDOW_MS);

      const releases: GoDecision[] = await Promise.all(
        Array.from({ length: 8 }, () =>
          acquireUntilReleased(limiter, { senderId, emailId: newId(), limit: 10, gapMs }),
        ),
      );

      expect(Math.min(...gapsBetween(releases))).toBeGreaterThanOrEqual(gapMs);
      expect(Math.max(...perWindow(releases))).toBeLessThanOrEqual(3);
      // Waiting for time, not for the limit: none of them was "deferred by the limit".
      expect(releases.some((release) => release.wasDeferred)).toBe(false);
    }, 30_000);

    it('works when the gap is longer than the window', async () => {
      const WINDOW_MS = 1000;
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      const gapMs = 1300;

      const releases = await Promise.all(
        Array.from({ length: 4 }, () =>
          acquireUntilReleased(limiter, { senderId, emailId: newId(), limit: 5, gapMs }),
        ),
      );

      expect(Math.min(...gapsBetween(releases))).toBeGreaterThanOrEqual(gapMs);
      expect(Math.max(...perWindow(releases))).toBe(1);
    }, 30_000);
  });

  describe('emails with different gaps on one sender', () => {
    it('holds each email to its own gap after whatever was sent before it', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const ask = (gapMs: number) =>
        acquireUntilReleased(limiter, { senderId, emailId: newId(), limit: 100, gapMs });

      const first = await ask(100);
      const slow = await ask(800);
      const quick = await ask(100);

      expect(slow.releasedAt - first.releasedAt).toBeGreaterThanOrEqual(800);
      expect(quick.releasedAt - slow.releasedAt).toBeGreaterThanOrEqual(100);
      expect(quick.releasedAt - slow.releasedAt).toBeLessThan(600);
    });
  });

  describe('housekeeping', () => {
    it('remembers the last send for longer than any gap could need, then forgets it', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const gapMs = 2000;

      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 10, gapMs });

      if (first.kind !== 'go') throw new Error('expected go');
      const key = `${senderKeyPrefix(senderId)}:last`;
      expect(await redis.get(key)).toBe(String(first.releasedAt));
      const now = await redisNow(redis);
      const ttl = await redis.pttl(key);
      expect(Math.abs(now + ttl - (first.releasedAt + gapMs + 3 * HOUR_MS))).toBeLessThan(1000);
    });

    it('refuses a gap that is not a whole number of milliseconds', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });

      await expect(
        limiter.acquire({ senderId: newId(), emailId: newId(), limit: 1, gapMs: -1 }),
      ).rejects.toThrow(/limiter was given a gap/);
      await expect(
        limiter.acquire({ senderId: newId(), emailId: newId(), limit: 1, gapMs: 0.5 }),
      ).rejects.toThrow(/limiter was given a gap/);
    });
  });
});
