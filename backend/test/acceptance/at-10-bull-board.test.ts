import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { newId } from '../../src/lib/ids.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { errorOf } from '../helpers/http.js';

/**
 * AT-10 — Open `/admin/queues`.
 *   Expected: 401 without credentials; live counts with them.
 *
 * The real application with the real Bull Board mounted on the real queues.
 */

const USER = 'operator';
// With a colon in it, which a password may have and a user name may not.
const PASSWORD = 'correct:horse-battery-staple';
const withBoard = () => testConfig({ BULL_BOARD_USER: USER, BULL_BOARD_PASSWORD: PASSWORD });

interface BoardQueue {
  name: string;
  counts: Record<string, number>;
  readOnlyMode: boolean;
  isPaused: boolean;
}

describe('AT-10: the queue dashboard at /admin/queues', () => {
  describe('with credentials configured', () => {
    const { app, queue, queues, logs } = useTestApp({ configure: withBoard });

    const authed = (path = '/admin/queues') => request(app).get(path).auth(USER, PASSWORD);
    const board = async (): Promise<BoardQueue[]> =>
      ((await authed('/admin/queues/api/queues')).body as { queues: BoardQueue[] }).queues;

    describe('without the right credentials', () => {
      it('answers 401 and asks for Basic authentication', async () => {
        const response = await request(app).get('/admin/queues');

        expect(response.status).toBe(401);
        expect(response.headers['www-authenticate']).toBe(
          'Basic realm="ReachInbox queues", charset="UTF-8"',
        );
        expect(errorOf(response).code).toBe('UNAUTHENTICATED');
        // Nothing of the dashboard, and nothing about the queues.
        expect(response.text).not.toMatch(/email-send|bull|<html/i);
      });

      it.each([
        ['a wrong password', USER, 'not-the-password'],
        ['a wrong user', 'someone', PASSWORD],
        ['the password cut short', USER, PASSWORD.slice(0, -1)],
        ['the password with more after it', USER, `${PASSWORD}x`],
        ['only the part of the password before its colon', USER, 'correct'],
        ['an empty password', USER, ''],
        ['user and password swapped', PASSWORD, USER],
        ['the right user in other capitals', USER.toUpperCase(), PASSWORD],
      ])('answers 401 for %s', async (_label, user, password) => {
        const response = await request(app).get('/admin/queues').auth(user, password);

        expect(response.status).toBe(401);
        expect(response.headers['www-authenticate']).toContain('Basic');
      });

      it.each([
        ['a bearer token', `Bearer ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`],
        ['credentials that are not base64', `Basic ${USER}:${PASSWORD}`],
        ['base64 with no colon in it', `Basic ${Buffer.from(USER + PASSWORD).toString('base64')}`],
        ['nothing after the scheme', 'Basic '],
      ])('answers 401 for %s', async (_label, header) => {
        const response = await request(app).get('/admin/queues').set('Authorization', header);

        expect(response.status).toBe(401);
      });

      it('protects every path under it, not only the page', async () => {
        for (const path of [
          '/admin/queues/api/queues',
          '/admin/queues/api/redis/stats',
          '/admin/queues/static/js/main.js',
          `/admin/queues/api/queues/email-send/${emailJobId(newId())}`,
          '/admin/queues/queue/email-send',
        ]) {
          expect((await request(app).get(path)).status, path).toBe(401);
        }
        expect((await request(app).put('/admin/queues/api/queues/email-send/pause')).status).toBe(
          401,
        );
      });

      it('is not opened by being signed in to the application', async () => {
        const { agent } = await loginAs(app);

        expect((await agent.get('/admin/queues')).status).toBe(401);
        expect((await agent.get('/admin/queues/api/queues')).status).toBe(401);
      });

      it('logs a wrong password, without the password, and not a request that had none', async () => {
        await request(app).get('/admin/queues');
        expect(logs.byEvent('ADMIN_AUTH_FAILED')).toEqual([]);

        await request(app).get('/admin/queues').auth(USER, 'a-wrong-guess-123');

        expect(logs.byEvent('ADMIN_AUTH_FAILED')).toMatchObject([{ level: 'warn' }]);
        expect(logs.raw()).not.toContain('a-wrong-guess-123');
        expect(logs.raw()).not.toContain(PASSWORD);
      });
    });

    describe('with the right credentials', () => {
      it('serves the dashboard', async () => {
        const response = await authed();

        expect(response.status).toBe(200);
        expect(response.headers['content-type']).toContain('text/html');
        expect(response.text).toContain('<title>ReachInbox queues</title>');
        // Its scripts are found under the same path, so they are behind the same password.
        expect(response.text).toContain('<base href="/admin/queues/"');
        // Not kept by the browser or anything in between.
        expect(response.headers['cache-control']).toBe('no-store');
        // The application's security headers apply to it as to everything else.
        expect(response.headers['content-security-policy']).toContain("default-src 'self'");
        expect(response.headers['x-content-type-options']).toBe('nosniff');
      });

      it('lists all three queues with their counts', async () => {
        const listed = await board();

        expect(listed.map((entry) => entry.name)).toEqual([
          'email-send',
          'notifications',
          'search-index',
        ]);
        for (const entry of listed) {
          expect(entry.counts).toMatchObject({
            waiting: 0,
            delayed: 0,
            active: 0,
            completed: 0,
            failed: 0,
          });
          expect(entry.readOnlyMode).toBe(false);
        }
      });

      it('shows live counts: jobs added now are counted now', async () => {
        const data = (id: string) => ({
          emailId: id,
          campaignId: newId(),
          senderId: newId(),
          userId: newId(),
          scheduledAt: new Date().toISOString(),
        });
        const [a, b, c] = [newId(), newId(), newId()];
        await queue.add(SEND_EMAIL_JOB, data(a), { jobId: emailJobId(a), delay: 3_600_000 });
        await queue.add(SEND_EMAIL_JOB, data(b), { jobId: emailJobId(b), delay: 3_600_000 });
        await queue.add(SEND_EMAIL_JOB, data(c), { jobId: emailJobId(c) });
        await queues.searchIndex.add('index-emails', { emailIds: [a] });

        const listed = await board();
        const counts = Object.fromEntries(listed.map((entry) => [entry.name, entry.counts]));

        expect(counts['email-send']).toMatchObject({ delayed: 2, waiting: 1 });
        expect(counts['search-index']).toMatchObject({ waiting: 1 });
        expect(counts.notifications).toMatchObject({ waiting: 0, delayed: 0 });
      });

      it('shows a job as identifiers and nothing else', async () => {
        const id = newId();
        await queue.add(
          SEND_EMAIL_JOB,
          {
            emailId: id,
            campaignId: newId(),
            senderId: newId(),
            userId: newId(),
            scheduledAt: '2026-11-01T10:00:00.000Z',
          },
          { jobId: emailJobId(id), delay: 3_600_000 },
        );

        const response = await authed(`/admin/queues/api/queues/email-send/${emailJobId(id)}`);

        expect(response.status).toBe(200);
        const job = (response.body as { job: { data: Record<string, unknown> } }).job;
        expect(Object.keys(job.data).sort()).toEqual([
          'campaignId',
          'emailId',
          'scheduledAt',
          'senderId',
          'userId',
        ]);
      });

      it('does not write an access-log line for each time the page asks', async () => {
        await authed('/admin/queues/api/queues');
        await authed('/admin/queues/api/queues');

        expect(
          logs
            .lines()
            .filter((line) => typeof line.path === 'string' && line.path.startsWith('/admin')),
        ).toEqual([]);
      });
    });

    describe('changing things (outside production)', () => {
      const pause = () =>
        request(app).put('/admin/queues/api/queues/notifications/pause').auth(USER, PASSWORD);

      it('lets the operator pause and resume a queue from the dashboard itself, and logs it', async () => {
        const paused = await pause()
          .set('Origin', 'http://127.0.0.1:4000')
          .set('Host', '127.0.0.1:4000');

        expect(paused.status).toBe(200);
        expect(await queues.notifications.isPaused()).toBe(true);
        expect(logs.byEvent('ADMIN_QUEUE_ACTION')).toMatchObject([
          { method: 'PUT', path: '/api/queues/notifications/pause' },
        ]);

        await request(app)
          .put('/admin/queues/api/queues/notifications/resume')
          .auth(USER, PASSWORD)
          .expect(200);
        expect(await queues.notifications.isPaused()).toBe(false);
      });

      it.each([
        ['another site', { Origin: 'https://evil.example' }],
        [
          'another port on this machine',
          { Origin: 'http://127.0.0.1:5173', Host: '127.0.0.1:4000' },
        ],
        ['a page the browser says is cross-site', { 'Sec-Fetch-Site': 'cross-site' }],
        [
          'a page the browser says is same-site but not same-origin',
          { 'Sec-Fetch-Site': 'same-site' },
        ],
        ['an origin that is not an origin', { Origin: 'null' }],
      ])('refuses a write from %s, even with the right password', async (_label, headers) => {
        const response = await pause().set(headers);

        expect(response.status).toBe(403);
        expect(errorOf(response).code).toBe('ORIGIN_NOT_ALLOWED');
        expect(await queues.notifications.isPaused()).toBe(false);
      });

      it('still asks for the password before it considers where a write came from', async () => {
        const response = await request(app)
          .put('/admin/queues/api/queues/notifications/pause')
          .set('Origin', 'https://evil.example');

        expect(response.status).toBe(401);
      });
    });

    describe('guessing the password', () => {
      it('is stopped after twenty wrong tries in a minute, and tells the caller to slow down', async () => {
        const statuses: number[] = [];
        for (let i = 0; i < 22; i += 1) {
          statuses.push((await request(app).get('/admin/queues').auth(USER, `guess-${i}`)).status);
        }

        expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401));
        expect(statuses.slice(20)).toEqual([429, 429]);
        // Even the right password has to wait now: the limit is on the address.
        const response = await authed();
        expect(response.status).toBe(429);
        expect(response.headers['retry-after']).toBeDefined();
      });

      it('does not count the requests of someone who is signed in', async () => {
        const statuses = new Set<number>();
        for (let i = 0; i < 40; i += 1) {
          statuses.add((await authed('/admin/queues/api/queues')).status);
        }

        expect([...statuses]).toEqual([200]);
      });
    });
  });

  describe('in production', () => {
    const { app, queues } = useTestApp({
      configure: () => ({ ...withBoard(), isProduction: true }),
    });

    it('shows the queues', async () => {
      const response = await request(app).get('/admin/queues/api/queues').auth(USER, PASSWORD);

      expect(response.status).toBe(200);
      const listed = (response.body as { queues: BoardQueue[] }).queues;
      expect(listed.map((entry) => entry.name)).toEqual([
        'email-send',
        'notifications',
        'search-index',
      ]);
      expect(listed.every((entry) => entry.readOnlyMode)).toBe(true);
    });

    it.each([
      ['put', '/admin/queues/api/queues/email-send/pause'],
      ['put', '/admin/queues/api/queues/email-send/empty'],
      ['put', '/admin/queues/api/queues/email-send/obliterate'],
      ['put', '/admin/queues/api/queues/email-send/retry/failed'],
      ['put', '/admin/queues/api/queues/pause'],
      ['post', '/admin/queues/api/queues/email-send/add'],
      ['patch', `/admin/queues/api/queues/email-send/${emailJobId(newId())}/update-data`],
    ] as const)('refuses %s %s, with the right password', async (method, path) => {
      const response = await request(app)[method](path).auth(USER, PASSWORD).send({});

      expect(response.status).toBe(405);
      expect(errorOf(response).code).toBe('METHOD_NOT_ALLOWED');
      expect(response.headers.allow).toBe('GET, HEAD');
      expect(await queues.email.isPaused()).toBe(false);
    });

    it('still answers 401 without credentials', async () => {
      expect((await request(app).get('/admin/queues')).status).toBe(401);
      expect((await request(app).put('/admin/queues/api/queues/email-send/pause')).status).toBe(
        401,
      );
    });
  });

  describe('with no credentials configured', () => {
    // The default test configuration has none.
    const development = useTestApp();
    const production = useTestApp({ configure: () => ({ ...testConfig(), isProduction: true }) });

    it.each([
      ['in development', () => development.app],
      ['in production', () => production.app],
    ])('does not exist %s: there is no open dashboard', async (_label, app) => {
      for (const path of [
        '/admin/queues',
        '/admin/queues/api/queues',
        '/admin/queues/static/js/main.js',
      ]) {
        const response = await request(app()).get(path);

        expect(response.status, path).toBe(404);
        expect(response.text).not.toMatch(/email-send|<html/i);
      }
      // Not with a password either: there is nothing there to log in to.
      expect((await request(app()).get('/admin/queues').auth('admin', 'admin')).status).toBe(404);
    });
  });
});
