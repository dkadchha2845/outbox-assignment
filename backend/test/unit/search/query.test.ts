import { describe, expect, it } from 'vitest';
import {
  buildSearchRequest,
  MAX_QUERY_TERMS,
  type SearchParams,
} from '../../../src/modules/search/query.js';
import { segments } from '../../../src/modules/search/search.service.js';

const USER = '01a11210-dd23-75f8-bb04-314b85813833';
const page = { page: 1, pageSize: 25 };

const filtersOf = (params: SearchParams) => {
  const query = buildSearchRequest(USER, params).body.query;
  const filter = query?.bool?.filter;
  return Array.isArray(filter) ? filter : [];
};
const mustOf = (params: SearchParams) => {
  const must = buildSearchRequest(USER, params).body.query?.bool?.must;
  return Array.isArray(must) ? must : [];
};

describe('the search request', () => {
  describe('the user filter', () => {
    const everyShape: SearchParams[] = [
      { ...page },
      { ...page, q: 'john' },
      { ...page, statuses: ['sent'] },
      { ...page, senderId: 'a-sender' },
      { ...page, from: new Date(0), to: new Date(1) },
      { ...page, q: 'a b c', statuses: ['sent', 'failed'], senderId: 'x', from: new Date(0) },
      // Values that look like they might want to be something else.
      { ...page, q: `userId:someone-else OR *` },
      { ...page, statuses: [] },
    ];

    it.each(everyShape)('is first, and names the caller, for %j', (params) => {
      const request = buildSearchRequest(USER, params);

      expect(filtersOf(params)[0]).toEqual({ term: { userId: USER } });
      expect(request.routing).toBe(USER);
      // In filter context: it cannot be outvoted, and it does not affect ranking.
      expect(request.body.query?.bool?.should).toBeUndefined();
    });

    it('is the only place a user ID appears', () => {
      const request = buildSearchRequest(USER, { ...page, q: 'userId:other', senderId: 'sender' });

      const userTerms = JSON.stringify(request.body).match(/"userId"/g) ?? [];
      // The filter, and the field left out of what is returned.
      expect(userTerms).toHaveLength(2);
      expect(request.body._source).toEqual({ excludes: ['userId'] });
    });
  });

  describe('the search text', () => {
    it('is passed as the value of a match, one per word, never as a query string', () => {
      const must = mustOf({ ...page, q: '  acme   invoice ' });

      expect(must).toHaveLength(2);
      expect(must.map((clause) => clause.multi_match?.query)).toEqual(['acme', 'invoice']);
      expect(must.map((clause) => clause.multi_match?.operator)).toEqual(['and', 'and']);
      expect(JSON.stringify(must)).not.toContain('query_string');
    });

    it('treats only the last word as unfinished', () => {
      const must = mustOf({ ...page, q: 'meeting follow' });

      expect(must.map((clause) => clause.multi_match?.type)).toEqual([
        'best_fields',
        'bool_prefix',
      ]);
    });

    it('ranks the address above the subject, and the subject above the body', () => {
      const [clause] = mustOf({ ...page, q: 'acme' });

      expect(clause?.multi_match?.fields).toEqual([
        'recipient^4',
        'recipient.parts^3',
        'recipient.prefix^2',
        'subject^2',
        'bodyText',
      ]);
    });

    it(`looks for at most ${MAX_QUERY_TERMS} words`, () => {
      const q = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');

      expect(mustOf({ ...page, q })).toHaveLength(MAX_QUERY_TERMS);
    });

    it('asks for no match and no highlight when there is no text', () => {
      const request = buildSearchRequest(USER, { ...page, statuses: ['sent'] });

      expect(mustOf({ ...page, statuses: ['sent'] })).toEqual([]);
      expect(request.body.highlight).toBeUndefined();
      expect(request.body.sort).toEqual([
        { scheduledAt: { order: 'desc' } },
        { id: { order: 'asc' } },
      ]);
    });

    it('sorts by relevance first when there is text, and always ends on the ID', () => {
      const request = buildSearchRequest(USER, { ...page, q: 'acme' });

      expect(request.body.sort).toEqual([
        { _score: { order: 'desc' } },
        { scheduledAt: { order: 'desc' } },
        { id: { order: 'asc' } },
      ]);
    });
  });

  describe('filters and pages', () => {
    it('adds each filter that was asked for, and no other', () => {
      expect(filtersOf({ ...page })).toHaveLength(1);
      expect(filtersOf({ ...page, statuses: ['sent', 'failed'] })[1]).toEqual({
        terms: { status: ['sent', 'failed'] },
      });
      expect(filtersOf({ ...page, senderId: 'abc' })[1]).toEqual({ term: { senderId: 'abc' } });
      expect(
        filtersOf({
          ...page,
          from: new Date('2026-11-01T00:00:00Z'),
          to: new Date('2026-11-02T00:00:00Z'),
        })[1],
      ).toEqual({
        range: {
          scheduledAt: { gte: '2026-11-01T00:00:00.000Z', lte: '2026-11-02T00:00:00.000Z' },
        },
      });
      expect(filtersOf({ ...page, from: new Date('2026-11-01T00:00:00Z') })[1]).toEqual({
        range: { scheduledAt: { gte: '2026-11-01T00:00:00.000Z' } },
      });
    });

    it('with only an end, the range has only an end', () => {
      expect(filtersOf({ ...page, to: new Date('2026-11-02T00:00:00Z') })[1]).toEqual({
        range: { scheduledAt: { lte: '2026-11-02T00:00:00.000Z' } },
      });
    });

    it('turns a page into an offset', () => {
      const request = buildSearchRequest(USER, { q: 'x', page: 4, pageSize: 20 });

      expect(request.body.from).toBe(60);
      expect(request.body.size).toBe(20);
      expect(request.body.track_total_hits).toBe(true);
    });
  });
});

describe('cutting a highlighted text into segments', () => {
  const S = '';
  const E = '';

  it.each([
    ['plain text', [{ text: 'plain text', match: false }]],
    [`${S}whole${E}`, [{ text: 'whole', match: true }]],
    [
      `a ${S}b${E} c ${S}d${E}`,
      [
        { text: 'a ', match: false },
        { text: 'b', match: true },
        { text: ' c ', match: false },
        { text: 'd', match: true },
      ],
    ],
    [
      `${S}a${E}${S}b${E}`,
      [
        { text: 'a', match: true },
        { text: 'b', match: true },
      ],
    ],
    ['', []],
    // Not well formed. Nothing is lost and nothing throws.
    [
      `a ${S}never closed`,
      [
        { text: 'a ', match: false },
        { text: 'never closed', match: true },
      ],
    ],
    [`${S}${E}empty`, [{ text: 'empty', match: false }]],
  ])('%j', (input, expected) => {
    expect(segments(input)).toEqual(expected);
  });

  it('leaves markup exactly as it was', () => {
    const parts = segments(`<b>${S}bold${E}</b> & <script>`);

    expect(parts.map((part) => part.text).join('')).toBe('<b>bold</b> & <script>');
  });
});
