import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { senderKeyPrefix, type SlotDecision } from '../../../src/modules/rate-limit/limiter.js';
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
 * The limiter against a real Redis. Each limiter has its own connection, as
 * each worker process has, so "many callers at once" is many connections
 * racing, not one connection taking turns.
 *
 * Windows here are one second long instead of one hour. The script knows
 * nothing about hours; the length is a parameter (RATE_LIMIT_WINDOW_MS).
 */

const WINDOW_MS = 1000;
const HOUR_MS = 3_600_000;

describe('the send limiter: sends per window', () => {
  // No gap between sends in this file: only the count per window is under test.
  // The gap has its own file, limiter-gap.test.ts.
  const redis = useTestRedis();
  const limiters = useTestLimiters();

  const windowHash = (senderId: string, windowStart: number) =>
    redis.hgetall(`${senderKeyPrefix(senderId)}:win:${windowStart}`);

  describe('below the limit', () => {
    it('says go, counts the send, and reports the window it was counted in', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const before = await redisNow(redis);

      const decision = await limiter.acquire({ senderId, emailId: newId(), limit: 3, gapMs: 0 });

      const after = await redisNow(redis);
      expect(decision).toMatchObject({
        kind: 'go',
        sentInWindow: 1,
        limitReached: false,
        wasDeferred: false,
      });
      if (decision.kind !== 'go') throw new Error('expected go');
      // Measured on Redis's clock, in a window aligned to the hour.
      expect(decision.releasedAt).toBeGreaterThanOrEqual(before);
      expect(decision.releasedAt).toBeLessThanOrEqual(after);
      expect(decision.windowStart % HOUR_MS).toBe(0);
      expect(decision.windowStart).toBe(decision.releasedAt - (decision.releasedAt % HOUR_MS));
      expect(await windowHash(senderId, decision.windowStart)).toMatchObject({
        reserved: '1',
        sent: '1',
      });
    });

    it('counts each sender separately', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const [a, b] = [newId(), newId()];

      const forA = [
        await limiter.acquire({ senderId: a, emailId: newId(), limit: 2, gapMs: 0 }),
        await limiter.acquire({ senderId: a, emailId: newId(), limit: 2, gapMs: 0 }),
        await limiter.acquire({ senderId: a, emailId: newId(), limit: 2, gapMs: 0 }),
      ];
      const forB = await limiter.acquire({ senderId: b, emailId: newId(), limit: 2, gapMs: 0 });

      expect(forA.map((decision) => decision.kind)).toEqual(['go', 'go', 'wait']);
      expect(forB).toMatchObject({ kind: 'go', sentInWindow: 1 });
    });
  });

  describe('at the limit', () => {
    it('tells the next email to wait for the next window, and keeps a place for it there', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      if (first.kind !== 'go') throw new Error('expected go');

      const second = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });

      const nextWindow = first.windowStart + HOUR_MS;
      expect(second).toMatchObject({
        kind: 'wait',
        until: nextWindow,
        windowStart: nextWindow,
        deferredByLimit: true,
      });
      if (second.kind !== 'wait') throw new Error('expected wait');
      // A duration that ends at the start of the next window, not a clock time.
      const now = await redisNow(redis);
      expect(Math.abs(now + second.waitMs - nextWindow)).toBeLessThan(250);
      const keptPlace = await windowHash(senderId, nextWindow);
      expect(keptPlace).toMatchObject({ reserved: '1' });
      expect(keptPlace.sent).toBeUndefined();
    });

    it('never says no: every email gets a place, in as many later windows as it takes', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const decisions: SlotDecision[] = [];
      for (let i = 0; i < 10; i += 1) {
        decisions.push(await limiter.acquire({ senderId, emailId: newId(), limit: 3, gapMs: 0 }));
      }

      const windows = decisions.map((decision) => decision.windowStart);
      const first = windows[0] ?? 0;
      // Three now, three in each of the next hours, and one left over.
      expect(windows.map((w) => (w - first) / HOUR_MS)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3]);
      expect(decisions.map((decision) => decision.kind)).toEqual([
        ...Array<string>(3).fill('go'),
        ...Array<string>(7).fill('wait'),
      ]);
    });

    it('keeps the same place when the same email asks again', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const emailId = newId();

      const asked = [
        await limiter.acquire({ senderId, emailId, limit: 1, gapMs: 0 }),
        await limiter.acquire({ senderId, emailId, limit: 1, gapMs: 0 }),
        await limiter.acquire({ senderId, emailId, limit: 1, gapMs: 0 }),
      ];

      expect(
        new Set(asked.map((decision) => (decision.kind === 'wait' ? decision.until : 0))).size,
      ).toBe(1);
      // One place was taken, not three: another email still gets the window after.
      const other = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      expect(other.windowStart).toBe(asked[0]!.windowStart + HOUR_MS);
      expect(await windowHash(senderId, asked[0]!.windowStart)).toMatchObject({ reserved: '1' });
    });
  });

  describe('across windows', () => {
    it('releases 2, 2, 1 across three windows for five emails with a limit of 2', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      await atStartOfNextWindow(redis, WINDOW_MS);

      const releases = await Promise.all(
        Array.from({ length: 5 }, () =>
          acquireUntilReleased(limiter, { senderId, emailId: newId(), limit: 2, gapMs: 0 }),
        ),
      );

      expect(perWindow(releases)).toEqual([2, 2, 1]);
      const windows = [...new Set(releases.map((release) => release.windowStart))].sort();
      // Consecutive windows: none was skipped.
      expect(windows.map((w) => w - (windows[0] ?? 0))).toEqual([0, WINDOW_MS, 2 * WINDOW_MS]);
    });

    it('starts counting again from zero in a new window', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      await atStartOfNextWindow(redis, WINDOW_MS);
      await limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs: 0 });
      await limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs: 0 });

      await atStartOfNextWindow(redis, WINDOW_MS);
      const inNewWindow = await limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs: 0 });

      expect(inNewWindow).toMatchObject({ kind: 'go', sentInWindow: 1 });
    });

    it('an email that comes back after its window has passed is counted in the window it is sent in', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      await atStartOfNextWindow(redis, WINDOW_MS);
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const late = newId();
      const told = await limiter.acquire({ senderId, emailId: late, limit: 1, gapMs: 0 });
      expect(told.kind).toBe('wait');

      // It does not come back at its time, but two windows later.
      await sleep(3 * WINDOW_MS);
      const filler = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const back = await limiter.acquire({ senderId, emailId: late, limit: 1, gapMs: 0 });

      // That window already had its one send, so the late email waits for the next.
      expect(filler).toMatchObject({ kind: 'go', sentInWindow: 1 });
      expect(back).toMatchObject({ kind: 'wait', windowStart: filler.windowStart + WINDOW_MS });
    });
  });

  describe('many callers at once', () => {
    it('never releases more than the limit in any window, from five connections racing', async () => {
      const connections = Array.from({ length: 5 }, () => limiters.create({ windowMs: WINDOW_MS }));
      const senderId = newId();
      const LIMIT = 7;
      await atStartOfNextWindow(redis, WINDOW_MS);

      const releases = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          acquireUntilReleased(connections[i % 5]!, {
            senderId,
            emailId: newId(),
            limit: LIMIT,
            gapMs: 0,
          }),
        ),
      );

      // All thirty were released, each once.
      expect(releases).toHaveLength(30);
      expect(new Set(releases.map((release) => release.emailId)).size).toBe(30);
      // Full windows, then the remainder. Not one window above the limit.
      expect(perWindow(releases)).toEqual([7, 7, 7, 7, 2]);
      // And what Redis itself counted agrees, for the windows it still remembers
      // (with one-second windows the earliest have already expired).
      const remembered = [];
      for (const windowStart of new Set(releases.map((release) => release.windowStart))) {
        const counted = await windowHash(senderId, windowStart);
        if (counted.sent !== undefined)
          remembered.push(Number(counted.sent), Number(counted.reserved));
      }
      expect(remembered.length).toBeGreaterThan(0);
      expect(Math.max(...remembered)).toBeLessThanOrEqual(LIMIT);
    });

    it('hands the last place in a window to exactly one of two hundred simultaneous callers', async () => {
      const connections = Array.from({ length: 8 }, () => limiters.create({ windowMs: HOUR_MS }));
      const senderId = newId();

      const decisions = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          connections[i % 8]!.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 }),
        ),
      );

      expect(decisions.filter((decision) => decision.kind === 'go')).toHaveLength(1);
      // The other 199 were each given a window of their own: nobody shares, nobody is refused.
      const waiting = decisions.filter((decision) => decision.kind === 'wait');
      expect(new Set(waiting.map((decision) => decision.windowStart)).size).toBe(199);
    });

    it('each email asked for concurrently by several workers still takes one place', async () => {
      const connections = Array.from({ length: 4 }, () => limiters.create({ windowMs: HOUR_MS }));
      const senderId = newId();
      const emailIds = Array.from({ length: 10 }, () => newId());

      // Every email is asked for four times at once, as four duplicate jobs would.
      const decisions = await Promise.all(
        emailIds.flatMap((emailId) =>
          connections.map((limiter) => limiter.acquire({ senderId, emailId, limit: 3, gapMs: 0 })),
        ),
      );

      // Three emails were released, once each.
      const released = decisions.filter((decision) => decision.kind === 'go');
      expect(released).toHaveLength(3);
      const firstWindow = released[0]!.windowStart;
      expect((await windowHash(senderId, firstWindow)).sent).toBe('3');
    });
  });

  describe('reaching the limit', () => {
    it('is reported by the send that reaches it, and by no other', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();

      const decisions = [];
      for (let i = 0; i < 6; i += 1) {
        decisions.push(await limiter.acquire({ senderId, emailId: newId(), limit: 4, gapMs: 0 }));
      }

      expect(
        decisions.map((decision) => (decision.kind === 'go' ? decision.limitReached : 'wait')),
      ).toEqual([false, false, false, true, 'wait', 'wait']);
    });

    it('is reported exactly once per window when many callers reach it together', async () => {
      const connections = Array.from({ length: 6 }, () => limiters.create({ windowMs: WINDOW_MS }));
      const senderId = newId();
      await atStartOfNextWindow(redis, WINDOW_MS);

      const releases = await Promise.all(
        Array.from({ length: 24 }, (_, i) =>
          acquireUntilReleased(connections[i % 6]!, {
            senderId,
            emailId: newId(),
            limit: 5,
            gapMs: 0,
          }),
        ),
      );

      // 5, 5, 5, 5, 4: four windows reached the limit, each said so once.
      const reached = releases.filter((release) => release.limitReached);
      expect(perWindow(releases)).toEqual([5, 5, 5, 5, 4]);
      expect(reached).toHaveLength(4);
      expect(new Set(reached.map((release) => release.windowStart)).size).toBe(4);
      expect(reached.every((release) => release.sentInWindow === 5)).toBe(true);
    });
  });

  describe('emails with different limits on one sender', () => {
    it('report the limit as reached once per window, not once per limit', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const reached: boolean[] = [];
      for (const limit of [2, 2, 4, 4, 4]) {
        const decision = await limiter.acquire({ senderId, emailId: newId(), limit, gapMs: 0 });
        reached.push(decision.kind === 'go' && decision.limitReached);
      }

      // The second send reaches the smaller limit. The fourth reaches the
      // larger one, in the same window, and stays quiet.
      expect(reached).toEqual([false, true, false, false, false]);
    });

    it('holds each to its own limit against the sender total', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const ask = (limit: number) =>
        limiter.acquire({ senderId, emailId: newId(), limit, gapMs: 0 });

      // A campaign limited to 2 an hour and one limited to 5, sharing a mailbox.
      const kinds = [
        (await ask(2)).kind, // sender total 1
        (await ask(2)).kind, // 2
        (await ask(2)).kind, // the small campaign has had its two
        (await ask(5)).kind, // 3: the large one still has room this hour
        (await ask(5)).kind, // 4
        (await ask(5)).kind, // 5
        (await ask(5)).kind, // the mailbox has sent five
      ];

      expect(kinds).toEqual(['go', 'go', 'wait', 'go', 'go', 'go', 'wait']);
    });

    it('does not let a low-limit email that is waiting push a higher-limit email out of the current window', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const waiting = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });

      const roomy = await limiter.acquire({ senderId, emailId: newId(), limit: 100, gapMs: 0 });

      expect(waiting).toMatchObject({ kind: 'wait', deferredByLimit: true });
      expect(roomy).toMatchObject({ kind: 'go', sentInWindow: 2 });
    });

    it('moves an email on when its window filled up, past its own limit, while it waited', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      await atStartOfNextWindow(redis, WINDOW_MS);
      // The window has one send; an email limited to 2 is kept a place in the NEXT window.
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const small = newId();
      const told = await limiter.acquire({ senderId, emailId: small, limit: 1, gapMs: 0 });
      if (told.kind !== 'wait') throw new Error('expected wait');

      // In that next window, emails with a high limit get in first.
      await atStartOfNextWindow(redis, WINDOW_MS);
      await limiter.acquire({ senderId, emailId: newId(), limit: 100, gapMs: 0 });
      const back = await limiter.acquire({ senderId, emailId: small, limit: 1, gapMs: 0 });

      // The mailbox has already sent one this window, which is this email's whole allowance.
      expect(back).toMatchObject({ kind: 'wait', deferredByLimit: true });
      expect(back.windowStart).toBe(told.windowStart + WINDOW_MS);
    });
  });

  describe('a place that could not be used', () => {
    it('is given back, so another email can have it', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      const ask = (emailId: string, limit: number) =>
        limiter.acquire({ senderId, emailId, limit, gapMs: 0 });
      await atStartOfNextWindow(redis, WINDOW_MS);
      // This window is full for an email limited to 1, so it is kept a place in the next.
      await ask(newId(), 1);
      const displaced = newId();
      const told = await ask(displaced, 1);
      if (told.kind !== 'wait') throw new Error('expected wait');

      // In that window a less restricted email is sent first.
      await atStartOfNextWindow(redis, WINDOW_MS);
      expect((await ask(newId(), 100)).kind).toBe('go');
      // The displaced email comes for its place and cannot use it: one has
      // been sent, which is its whole allowance. It moves on.
      expect(await ask(displaced, 1)).toMatchObject({ kind: 'wait' });

      // Its place went back. The window has released one send, and an email
      // allowed two per window gets the second.
      expect(await windowHash(senderId, told.windowStart)).toMatchObject({
        reserved: '1',
        sent: '1',
      });
      expect(await ask(newId(), 2)).toMatchObject({ kind: 'go', sentInWindow: 2 });
    });
  });

  describe('which emails a window released', () => {
    it('remembers the emails it released in a window, and not the ones it told to wait', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const [a, b, c] = [newId(), newId(), newId()];

      const first = await limiter.acquire({ senderId, emailId: a, limit: 2, gapMs: 0 });
      await limiter.acquire({ senderId, emailId: b, limit: 2, gapMs: 0 });
      const third = await limiter.acquire({ senderId, emailId: c, limit: 2, gapMs: 0 });

      expect(third.kind).toBe('wait');
      const released = await limiter.releasedIn(senderId, first.windowStart);
      expect(released.sort()).toEqual([a, b].sort());
    });

    it('keeps each window, and each sender, to itself', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const [senderId, other] = [newId(), newId()];
      await atStartOfNextWindow(redis, WINDOW_MS);
      const [a, b] = [newId(), newId()];

      const first = await acquireUntilReleased(limiter, {
        senderId,
        emailId: a,
        limit: 1,
        gapMs: 0,
      });
      const second = await acquireUntilReleased(limiter, {
        senderId,
        emailId: b,
        limit: 1,
        gapMs: 0,
      });
      await limiter.acquire({ senderId: other, emailId: newId(), limit: 1, gapMs: 0 });

      expect(second.windowStart).toBe(first.windowStart + WINDOW_MS);
      expect(await limiter.releasedIn(senderId, first.windowStart)).toEqual([a]);
      expect(await limiter.releasedIn(senderId, second.windowStart)).toEqual([b]);
      // A window nothing was released in.
      expect(await limiter.releasedIn(senderId, first.windowStart - WINDOW_MS)).toEqual([]);
    });

    it('is forgotten when the window is', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const now = await redisNow(redis);

      const ttl = await redis.pttl(`${senderKeyPrefix(senderId)}:rel:${first.windowStart}`);

      expect(Math.abs(now + ttl - (first.windowStart + 3 * HOUR_MS))).toBeLessThan(1000);
    });
  });

  describe('housekeeping', () => {
    it('lets a window be forgotten two windows after it ends, and a kept place soon after its time', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      const first = await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      const emailId = newId();
      const second = await limiter.acquire({ senderId, emailId, limit: 1, gapMs: 0 });
      if (second.kind !== 'wait') throw new Error('expected wait');
      const now = await redisNow(redis);

      const windowTtl = await redis.pttl(`${senderKeyPrefix(senderId)}:win:${first.windowStart}`);
      const placeTtl = await redis.pttl(`${senderKeyPrefix(senderId)}:res:${emailId}`);

      expect(Math.abs(now + windowTtl - (first.windowStart + 3 * HOUR_MS))).toBeLessThan(1000);
      expect(Math.abs(now + placeTtl - (second.until + 3 * HOUR_MS))).toBeLessThan(1000);
    });

    it('leaves no key for a place once it has been used', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();

      await limiter.acquire({ senderId, emailId: newId(), limit: 5, gapMs: 0 });

      expect(await redis.keys(`${senderKeyPrefix(senderId)}:res:*`)).toEqual([]);
    });

    it('keeps every key of a sender under one hash tag', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });
      await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 });

      const keys = await redis.keys('rl:*');

      expect(keys.length).toBeGreaterThanOrEqual(3);
      expect(keys.every((key) => key.startsWith(`rl:{${senderId}}:`))).toBe(true);
    });

    it('still works after Redis has forgotten the script', async () => {
      const limiter = limiters.create({ windowMs: HOUR_MS });
      const senderId = newId();
      await limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs: 0 });

      await redis.script('FLUSH');
      const after = await limiter.acquire({ senderId, emailId: newId(), limit: 2, gapMs: 0 });

      expect(after).toMatchObject({ kind: 'go', sentInWindow: 2 });
    });

    it('asks again later, keeping nothing, when every window within reach is full', async () => {
      const limiter = limiters.create({ windowMs: WINDOW_MS });
      const senderId = newId();
      // 501 emails at one per window: one goes now, 499 are kept a place in
      // the next 499 windows, and the last is beyond where the script looks.
      const decisions: SlotDecision[] = [];
      for (let i = 0; i < 501; i += 1) {
        decisions.push(await limiter.acquire({ senderId, emailId: newId(), limit: 1, gapMs: 0 }));
      }

      const last = decisions.at(-1)!;
      const first = decisions[0]!;
      expect(last).toMatchObject({ kind: 'wait', deferredByLimit: true });
      expect(last.windowStart).toBe(first.windowStart + 500 * WINDOW_MS);
      expect(await redis.keys(`${senderKeyPrefix(senderId)}:res:*`)).toHaveLength(499);
    });
  });

  describe('what it refuses to be given', () => {
    const limiter = () => limiters.create({ windowMs: HOUR_MS });

    it.each([
      [
        'a sender ID that could break out of its key',
        { senderId: 'a}:x{b', emailId: newId(), limit: 1, gapMs: 0 },
      ],
      ['an email ID with a space', { senderId: newId(), emailId: 'a b', limit: 1, gapMs: 0 }],
      ['a limit of zero', { senderId: newId(), emailId: newId(), limit: 0, gapMs: 0 }],
      ['a fractional limit', { senderId: newId(), emailId: newId(), limit: 1.5, gapMs: 0 }],
    ])('%s', async (_name, request) => {
      await expect(limiter().acquire(request)).rejects.toThrow(/limiter was given/);
      expect(await redis.keys('rl:*')).toEqual([]);
    });
  });
});
