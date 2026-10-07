import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import type { EmailListItem } from '../../src/modules/emails/email.service.js';
import { createSearchClient } from '../../src/modules/search/client.js';
import { createSearchIndexer } from '../../src/modules/search/indexer.js';
import type { SearchResultItem } from '../../src/modules/search/search.service.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs, twoUsers } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import {
  createCampaign,
  createEmail,
  createSender,
  failedAt,
  sentAt,
} from '../helpers/factories.js';
import { dataOf, errorOf } from '../helpers/http.js';
import { useTestSearch } from '../helpers/search.js';

/**
 * AT-9 — Search by recipient, by subject, by status.
 *   Expected: matching emails are returned; another user's emails never are.
 *
 * The real API in front of the real Elasticsearch. Documents get there the
 * way they do in production, through the indexer reading PostgreSQL; only the
 * queue between is left out, because it has tests of its own.
 */

describe('AT-9: GET /api/search/emails', () => {
  const { app, db } = useTestApp();
  const search = useTestSearch();
  const indexer = createSearchIndexer({
    client: search.client,
    alias: search.alias,
    emails: createEmailRepository(db),
  });

  /** One campaign of a user, with one email per recipient, indexed and searchable. */
  const seed = async (
    userId: string,
    campaign: { subject?: string; bodyText?: string; senderId?: string },
    emails: (Partial<Prisma.EmailUncheckedCreateInput> & { recipient: string })[],
  ) => {
    const stored = await createCampaign(db, {
      userId,
      subject: 'Meeting follow-up',
      bodyText: 'Hi, just following up on our meeting last week.',
      ...campaign,
    });
    const ids: string[] = [];
    for (const [sequence, email] of emails.entries()) {
      ids.push((await createEmail(db, { campaignId: stored.id, sequence, ...email })).id);
    }
    await indexer.indexEmails(ids);
    await search.refresh();
    return { campaign: stored, ids };
  };

  const find = async (agent: TestAgent, query: Record<string, string | number>) => {
    const response = await agent.get('/api/search/emails').query(query);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return {
      items: dataOf<SearchResultItem[]>(response),
      meta: (
        response.body as {
          meta: { total: number; totalPages: number; page: number; pageSize: number };
        }
      ).meta,
    };
  };
  const recipients = async (agent: TestAgent, query: Record<string, string | number>) =>
    (await find(agent, query)).items.map((item) => item.recipient).sort();

  describe('by recipient', () => {
    it.each([
      ['the whole address', 'john.smith@acme.com'],
      ['the address in other capitals', 'John.Smith@ACME.com'],
      ['the name', 'john'],
      ['the surname', 'smith'],
      ['the company', 'acme'],
      ['the domain', 'acme.com'],
      ['the first letters, while typing', 'joh'],
      ['an unfinished address', 'john.smith@ac'],
      ['two parts in any order', 'smith john'],
    ])('finds an email by %s', async (_label, q) => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, {}, [
        { recipient: 'john.smith@acme.com' },
        { recipient: 'maria.garcia@globex.org' },
      ]);

      expect(await recipients(agent, { q })).toEqual(['john.smith@acme.com']);
    });

    it('wants every part of an address that was typed, not any of them', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, {}, [
        { recipient: 'john.smith@acme.com' },
        { recipient: 'john.jones@acme.com' },
        { recipient: 'anna.smith@globex.org' },
      ]);

      expect(await recipients(agent, { q: 'john.smith' })).toEqual(['john.smith@acme.com']);
      expect(await recipients(agent, { q: 'smith@acme' })).toEqual(['john.smith@acme.com']);
    });

    it('does not find an address by letters from the middle of it', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, {}, [{ recipient: 'john.smith@acme.com' }]);

      expect(await recipients(agent, { q: 'mith' })).toEqual([]);
      expect(await recipients(agent, { q: 'ohn' })).toEqual([]);
    });
  });

  describe('by subject and body', () => {
    it('finds emails by a word of the subject, whole or still being typed', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, { subject: 'Quarterly invoice attached' }, [
        { recipient: 'a@example.com' },
      ]);
      await seed(user.id, { subject: 'Welcome aboard' }, [{ recipient: 'b@example.com' }]);

      expect(await recipients(agent, { q: 'invoice' })).toEqual(['a@example.com']);
      expect(await recipients(agent, { q: 'INVOICE' })).toEqual(['a@example.com']);
      expect(await recipients(agent, { q: 'invo' })).toEqual(['a@example.com']);
      expect(await recipients(agent, { q: 'quarterly invoice' })).toEqual(['a@example.com']);
      expect(await recipients(agent, { q: 'receipt' })).toEqual([]);
    });

    it('finds emails by a word of the body', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, { bodyText: 'Your renewal is due on Friday.' }, [
        { recipient: 'a@example.com' },
      ]);
      await seed(user.id, { bodyText: 'Thanks for joining us.' }, [{ recipient: 'b@example.com' }]);

      expect(await recipients(agent, { q: 'renewal' })).toEqual(['a@example.com']);
    });

    it('wants every word, each wherever it is found', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, { subject: 'Invoice for March' }, [
        { recipient: 'john@acme.com' },
        { recipient: 'maria@globex.org' },
      ]);
      await seed(user.id, { subject: 'Welcome aboard' }, [{ recipient: 'peter@acme.com' }]);

      // A recipient at acme and a subject about an invoice: one email has both.
      expect(await recipients(agent, { q: 'acme invoice' })).toEqual(['john@acme.com']);
      expect(await recipients(agent, { q: 'acme' })).toEqual(['john@acme.com', 'peter@acme.com']);
    });

    it('ranks a match in the address above a match in the body', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, { bodyText: 'Say hello to acme for me.' }, [
        { recipient: 'someone@example.com' },
      ]);
      await seed(user.id, {}, [{ recipient: 'buyer@acme.com' }]);

      const { items } = await find(agent, { q: 'acme' });

      expect(items.map((item) => item.recipient)).toEqual([
        'buyer@acme.com',
        'someone@example.com',
      ]);
    });
  });

  describe('by status and other filters', () => {
    const mixed = async (userId: string) => {
      const at = new Date('2026-09-01T10:00:00.000Z');
      await seed(userId, {}, [
        { recipient: 'waiting@example.com', scheduledAt: new Date('2026-12-01T10:00:00.000Z') },
        { recipient: 'sent@example.com', ...sentAt(at) },
        { recipient: 'failed@example.com', ...failedAt(at) },
      ]);
    };

    it('filters by one status, or several', async () => {
      const { agent, user } = await loginAs(app);
      await mixed(user.id);

      expect(await recipients(agent, { status: 'sent' })).toEqual(['sent@example.com']);
      expect(await recipients(agent, { status: 'scheduled' })).toEqual(['waiting@example.com']);
      expect(await recipients(agent, { status: 'sent,failed' })).toEqual([
        'failed@example.com',
        'sent@example.com',
      ]);
      expect(await recipients(agent, { status: 'processing' })).toEqual([]);
    });

    it('combines a status with a search text', async () => {
      const { agent, user } = await loginAs(app);
      await mixed(user.id);

      expect(await recipients(agent, { q: 'meeting', status: 'failed' })).toEqual([
        'failed@example.com',
      ]);
      expect(await recipients(agent, { q: 'waiting', status: 'failed' })).toEqual([]);
    });

    it('filters by when an email is planned to go, both ends included', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, {}, [
        { recipient: 'early@example.com', scheduledAt: new Date('2026-11-01T09:00:00.000Z') },
        { recipient: 'middle@example.com', scheduledAt: new Date('2026-11-15T09:00:00.000Z') },
        { recipient: 'late@example.com', scheduledAt: new Date('2026-11-30T09:00:00.000Z') },
      ]);

      expect(
        await recipients(agent, { from: '2026-11-10T00:00:00Z', to: '2026-11-20T00:00:00Z' }),
      ).toEqual(['middle@example.com']);
      expect(await recipients(agent, { from: '2026-11-15T09:00:00Z' })).toEqual([
        'late@example.com',
        'middle@example.com',
      ]);
      expect(await recipients(agent, { to: '2026-11-15T09:00:00.000Z' })).toEqual([
        'early@example.com',
        'middle@example.com',
      ]);
      // A time zone other than UTC is understood, not ignored.
      expect(await recipients(agent, { to: '2026-11-01T14:30:00+05:30' })).toEqual([
        'early@example.com',
      ]);
    });

    it('filters by sender', async () => {
      const { agent, user } = await loginAs(app);
      const other = await createSender(db, { userId: user.id });
      const first = await seed(user.id, {}, [{ recipient: 'a@example.com' }]);
      await seed(user.id, { senderId: other.id }, [{ recipient: 'b@example.com' }]);

      expect(await recipients(agent, { senderId: other.id })).toEqual(['b@example.com']);
      expect(await recipients(agent, { senderId: first.campaign.senderId })).toEqual([
        'a@example.com',
      ]);
    });

    it('lists newest planned first when there is no search text', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, {}, [
        { recipient: 'second@example.com', scheduledAt: new Date('2026-11-02T09:00:00.000Z') },
        { recipient: 'third@example.com', scheduledAt: new Date('2026-11-03T09:00:00.000Z') },
        { recipient: 'first@example.com', scheduledAt: new Date('2026-11-01T09:00:00.000Z') },
      ]);

      const { items } = await find(agent, { status: 'scheduled' });

      expect(items.map((item) => item.recipient)).toEqual([
        'third@example.com',
        'second@example.com',
        'first@example.com',
      ]);
      expect(items[0]?.highlights).toEqual({});
    });
  });

  describe('the requests the dashboard makes', () => {
    // frontend/src/services/search.ts and hooks/useEmailSearch.ts: each mail
    // view searches within its own statuses, 25 to a page, and turns a day
    // picked in the filter into that whole day in the reader's time zone.
    const both = async (userId: string) => {
      const at = new Date('2026-10-05T09:00:00.000Z');
      await seed(userId, { subject: 'Acme renewal' }, [
        { recipient: 'waiting@example.com', scheduledAt: new Date('2026-10-06T09:00:00.000Z') },
        { recipient: 'next.day@example.com', scheduledAt: new Date('2026-10-07T00:00:00.000Z') },
        { recipient: 'sent@example.com', ...sentAt(at) },
        { recipient: 'failed@example.com', ...failedAt(at) },
      ]);
    };

    it('the Scheduled view: text within scheduled and processing', async () => {
      const { agent, user } = await loginAs(app);
      await both(user.id);

      const found = await find(agent, {
        q: 'acme',
        status: 'scheduled,processing',
        page: 1,
        pageSize: 25,
      });

      expect(found.items.map((item) => item.recipient).sort()).toEqual([
        'next.day@example.com',
        'waiting@example.com',
      ]);
      expect(found.meta).toMatchObject({ page: 1, pageSize: 25, total: 2, totalPages: 1 });
      expect(found.items.every((item) => Array.isArray(item.highlights.subject))).toBe(true);
    });

    it('the Sent view: sent and failed together, or the one its filter chose', async () => {
      const { agent, user } = await loginAs(app);
      await both(user.id);
      const page = { page: 1, pageSize: 25 };

      expect(await recipients(agent, { q: 'acme', status: 'sent,failed', ...page })).toEqual([
        'failed@example.com',
        'sent@example.com',
      ]);
      expect(await recipients(agent, { q: 'acme', status: 'failed', ...page })).toEqual([
        'failed@example.com',
      ]);
    });

    it('a day picked in the filter: from its first millisecond to its last, and no text needed', async () => {
      const { agent, user } = await loginAs(app);
      await both(user.id);

      // 6 October, for a reader in UTC, as `toISOString()` writes the two ends.
      expect(
        await recipients(agent, {
          status: 'scheduled,processing',
          from: '2026-10-06T00:00:00.000Z',
          to: '2026-10-06T23:59:59.999Z',
          page: 1,
          pageSize: 25,
        }),
      ).toEqual(['waiting@example.com']);
      // The same day for a reader five and a half hours ahead ends earlier, and still excludes the 7th.
      expect(
        await recipients(agent, {
          status: 'scheduled,processing',
          from: '2026-10-05T18:30:00.000Z',
          to: '2026-10-06T18:29:59.999Z',
          page: 1,
          pageSize: 25,
        }),
      ).toEqual(['waiting@example.com']);
    });

    it('a sender picked in the filter, alone', async () => {
      const { agent, user } = await loginAs(app);
      const { campaign } = await seed(user.id, {}, [{ recipient: 'mine@example.com' }]);
      await seed(user.id, {}, [{ recipient: 'other.sender@example.com' }]);

      expect(
        await recipients(agent, {
          status: 'scheduled,processing',
          senderId: campaign.senderId,
          page: 1,
          pageSize: 25,
        }),
      ).toEqual(['mine@example.com']);
    });
  });

  describe("another user's emails", () => {
    it('are never returned, whatever matches', async () => {
      const { alice, bob } = await twoUsers(app);
      await seed(alice.user.id, {}, [{ recipient: 'john.smith@acme.com' }]);
      await seed(bob.user.id, {}, [
        { recipient: 'john.smith@acme.com' },
        { recipient: 'john.jones@acme.com', ...sentAt(new Date('2026-09-01T10:00:00.000Z')) },
      ]);

      const mine = await find(alice.agent, { q: 'john' });
      const theirs = await find(bob.agent, { q: 'john' });

      expect(mine.items).toHaveLength(1);
      expect(mine.meta.total).toBe(1);
      expect(theirs.meta.total).toBe(2);
      const ownIds = new Set(
        (await db.email.findMany({ where: { userId: alice.user.id } })).map((email) => email.id),
      );
      expect(mine.items.every((item) => ownIds.has(item.id))).toBe(true);
      // Not by status either, where there is no text to match at all.
      expect((await find(alice.agent, { status: 'sent' })).meta.total).toBe(0);
    });

    it('cannot be reached by naming the other user, their sender, or query syntax', async () => {
      const { alice, bob } = await twoUsers(app);
      await seed(alice.user.id, {}, [{ recipient: 'mine@example.com' }]);
      const theirs = await seed(bob.user.id, {}, [{ recipient: 'theirs@example.com' }]);
      const bobId = bob.user.id;

      const attempts: Record<string, string>[] = [
        // A parameter the endpoint does not have.
        { q: 'example', userId: bobId },
        { status: 'scheduled', userId: bobId },
        // Their sender, which is a real filter.
        { senderId: theirs.campaign.senderId },
        // Query-string syntax, in case anything parsed it.
        { q: `userId:${bobId}` },
        { q: `example OR userId:${bobId}` },
        { q: '*' },
        { q: '*:*' },
        { q: 'theirs@example.com OR mine@example.com' },
        { q: `") OR ("1"="1` },
        { q: '{"match_all":{}}' },
        { q: `theirs* AND _routing:${bobId}` },
      ];

      for (const attempt of attempts) {
        const { items } = await find(alice.agent, attempt);
        expect(
          items
            .map((item) => item.recipient)
            .filter((recipient) => recipient !== 'mine@example.com'),
          JSON.stringify(attempt),
        ).toEqual([]);
      }
    });

    it('are not counted in the totals', async () => {
      const { alice, bob } = await twoUsers(app);
      await seed(
        bob.user.id,
        {},
        Array.from({ length: 7 }, (_, i) => ({ recipient: `lead-${i}@example.com` })),
      );

      const { items, meta } = await find(alice.agent, { q: 'lead' });

      expect(items).toEqual([]);
      expect(meta).toMatchObject({ total: 0, totalPages: 0 });
    });
  });

  describe('what a result looks like', () => {
    it('is the same row the lists return, plus where it matched, and no owner', async () => {
      const { agent, user } = await loginAs(app);
      await seed(user.id, { subject: 'Meeting follow-up' }, [{ recipient: 'john.smith@acme.com' }]);
      const [listed] = dataOf<EmailListItem[]>(await agent.get('/api/emails/scheduled'));

      const [found] = (await find(agent, { q: 'meeting' })).items;

      expect(found).toEqual({
        ...listed,
        highlights: {
          subject: [
            { text: 'Meeting', match: true },
            { text: ' follow-up', match: false },
          ],
          body: [
            [
              { text: 'Hi, just following up on our ', match: false },
              { text: 'meeting', match: true },
              { text: ' last week.', match: false },
            ],
          ],
        },
      });
      expect(JSON.stringify(found)).not.toContain(user.id);
    });

    it('returns markup in a subject as the text it is, cut only where the search matched', async () => {
      const { agent, user } = await loginAs(app);
      const subject = '<img src=x onerror=alert(1)> Renewal <b>offer</b> & more';
      await seed(user.id, { subject }, [{ recipient: 'a@example.com' }]);

      const [found] = (await find(agent, { q: 'renewal' })).items;

      // Nothing is escaped, nothing is wrapped in tags: the pieces are plain
      // strings that add up to the subject, for the dashboard to show as text.
      expect(found?.subject).toBe(subject);
      expect(found?.highlights.subject?.map((part) => part.text).join('')).toBe(subject);
      expect(found?.highlights.subject?.filter((part) => part.match)).toEqual([
        { text: 'Renewal', match: true },
      ]);
    });

    it('gives a short preview of a long body, and at most two excerpts', async () => {
      const { agent, user } = await loginAs(app);
      const bodyText = Array.from(
        { length: 40 },
        (_, i) => `Paragraph ${i} mentions the renewal once.`,
      ).join(' ');
      await seed(user.id, { bodyText }, [{ recipient: 'a@example.com' }]);

      const [found] = (await find(agent, { q: 'renewal' })).items;

      expect(found?.preview.length).toBeLessThanOrEqual(140);
      expect(found?.highlights.body).toHaveLength(2);
      expect(found?.highlights.body?.flat().some((part) => part.match)).toBe(true);
    });
  });

  describe('pages', () => {
    it('returns each result once across pages, and says how many there are', async () => {
      const { agent, user } = await loginAs(app);
      // All planned for the same moment, so only the tie-break orders them.
      const at = new Date('2026-11-01T09:00:00.000Z');
      await seed(
        user.id,
        {},
        Array.from({ length: 25 }, (_, i) => ({
          recipient: `lead-${i}@example.com`,
          scheduledAt: at,
        })),
      );

      const pages = await Promise.all(
        [1, 2, 3, 4].map((page) => find(agent, { q: 'lead', page, pageSize: 10 })),
      );

      expect(pages.map((page) => page.items.length)).toEqual([10, 10, 5, 0]);
      expect(pages[0]?.meta).toEqual({ page: 1, pageSize: 10, total: 25, totalPages: 3 });
      const all = pages.flatMap((page) => page.items.map((item) => item.id));
      expect(new Set(all).size).toBe(25);
    });

    it.each([
      [{ q: 'x', page: 101, pageSize: 100 }, 'query.page'],
      [{ q: 'x', page: 2, pageSize: 101 }, 'query.pageSize'],
      [{ q: 'x', page: 0 }, 'query.page'],
    ])('refuses %j', async (query, path) => {
      const { agent } = await loginAs(app);

      const response = await agent.get('/api/search/emails').query(query);

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.map((detail) => detail.path)).toContain(path);
    });

    it('allows the last page inside the limit', async () => {
      const { agent } = await loginAs(app);

      expect((await find(agent, { q: 'x', page: 100, pageSize: 100 })).items).toEqual([]);
    });
  });

  describe('what it refuses', () => {
    it.each([
      [{}, 'query.q'],
      [{ q: '   ' }, 'query.q'],
      [{ q: 'x'.repeat(201) }, 'query.q'],
      [{ status: 'cancelled' }, 'query.status'],
      [{ status: 'sent,nonsense' }, 'query.status'],
      [{ senderId: 'not-a-uuid' }, 'query.senderId'],
      [{ from: 'yesterday' }, 'query.from'],
      [{ from: '2026-11-20T00:00:00Z', to: '2026-11-10T00:00:00Z' }, 'query.to'],
    ])('answers 422 for %j', async (query, path) => {
      const { agent } = await loginAs(app);

      const response = await agent.get('/api/search/emails').query(query);

      expect(response.status).toBe(422);
      expect(errorOf(response).code).toBe('VALIDATION_ERROR');
      expect(
        errorOf(response).details?.map((detail) => detail.path.split('.').slice(0, 2).join('.')),
      ).toContain(path);
    });

    it('requires a session', async () => {
      const response = await request(app).get('/api/search/emails').query({ q: 'john' });

      expect(response.status).toBe(401);
    });
  });

  describe('when Elasticsearch cannot be reached', () => {
    const cutOff = useTestApp({
      overrides: {
        searchClient: createSearchClient(
          // A port nothing listens on.
          { ...testConfig().elasticsearch, url: 'http://127.0.0.1:9' },
          { requestTimeoutMs: 1000 },
        ),
      },
    });

    it('answers 503 SEARCH_UNAVAILABLE, and the lists go on working', async () => {
      const { agent, user } = await loginAs(cutOff.app);
      const campaign = await createCampaign(cutOff.db, { userId: user.id });
      await createEmail(cutOff.db, { campaignId: campaign.id });

      const response = await agent.get('/api/search/emails').query({ q: 'private search text' });

      expect(response.status).toBe(503);
      expect(errorOf(response).code).toBe('SEARCH_UNAVAILABLE');
      expect(response.headers['retry-after']).toBe('5');
      expect(JSON.stringify(response.body)).not.toContain('127.0.0.1');
      // What was searched for is not in the log.
      expect(cutOff.logs.byEvent('ELASTICSEARCH_UNAVAILABLE')).toMatchObject([
        { level: 'warn', kind: 'unavailable' },
      ]);
      expect(cutOff.logs.raw()).not.toContain('private search text');

      const listed = await agent.get('/api/emails/scheduled');
      expect(listed.status).toBe(200);
      expect(dataOf<EmailListItem[]>(listed)).toHaveLength(1);
    });

    it('answers 503, not an empty page, when the index is missing', async () => {
      const { agent } = await loginAs(app);
      await search.wipe();

      const response = await agent.get('/api/search/emails').query({ q: 'john' });

      expect(response.status).toBe(503);
      expect(errorOf(response).code).toBe('SEARCH_UNAVAILABLE');
    });
  });
});
