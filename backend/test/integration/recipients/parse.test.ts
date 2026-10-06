import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ParsedUpload } from '../../../src/modules/recipients/recipients.service.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import { dataOf, errorOf } from '../../helpers/http.js';

const fixturePath = (name: string): string =>
  fileURLToPath(new URL(`../../fixtures/recipients/${name}`, import.meta.url));
const ENDPOINT = '/api/emails/recipients/parse';

describe('POST /api/emails/recipients/parse', () => {
  const { app, db, logs, config } = useTestApp({
    configure: (base) => ({
      ...base,
      limits: { ...base.limits, maxRecipientsPerCampaign: 500 },
    }),
  });

  const upload = async (content: string | Buffer, filename: string) => {
    const { agent } = await loginAs(app);
    return agent.post(ENDPOINT).attach('file', Buffer.from(content), filename);
  };

  describe('a realistic CSV', () => {
    it('reports exact counts and lists the valid, invalid, and duplicate rows', async () => {
      const response = await upload(readFileSync(fixturePath('leads.csv')), 'leads.csv');

      expect(response.status).toBe(200);
      expect(dataOf<ParsedUpload>(response)).toEqual({
        counts: { rows: 12, valid: 7, invalid: 3, duplicates: 2 },
        valid: [
          'john.smith@acme.example',
          'olive@martin-lopez.example',
          'priya.nair@globex.example',
          'chen.wei@initech.example',
          'fatima.khan@umbrella.example',
          'sarah.wilson@stark.example',
          'hannah.berg@soylent.example',
        ],
        invalid: [
          { row: 8, value: 'not-an-email', reason: 'INVALID_SYNTAX' },
          { row: 9, value: 'lucas@', reason: 'INVALID_SYNTAX' },
          { row: 13, value: 'diego @wonka.example', reason: 'INVALID_SYNTAX' },
        ],
        duplicates: [
          { row: 10, value: 'john.smith@acme.example' },
          { row: 15, value: 'priya.nair@globex.example' },
        ],
        detectedColumn: 'Email',
        truncated: { invalid: false, duplicates: false },
      });
    });

    it('accounts for every row: valid + invalid + duplicates = rows', async () => {
      const { counts } = dataOf<ParsedUpload>(
        await upload(readFileSync(fixturePath('leads.csv')), 'leads.csv'),
      );

      expect(counts.valid + counts.invalid + counts.duplicates).toBe(counts.rows);
    });
  });

  it('reads a plain text file', async () => {
    const response = await upload(readFileSync(fixturePath('leads.txt')), 'leads.txt');

    expect(dataOf<ParsedUpload>(response)).toMatchObject({
      counts: { rows: 8, valid: 6, invalid: 1, duplicates: 1 },
      detectedColumn: null,
    });
  });

  it('stores nothing: the upload is parsed and discarded', async () => {
    await upload('email\nada@example.com\n', 'leads.csv');

    expect(await db.email.count()).toBe(0);
    expect(await db.emailCampaign.count()).toBe(0);
  });

  it('never writes addresses from the file to the log', async () => {
    await upload('email\nprivate.person@example.com\n', 'leads.csv');

    expect(logs.raw()).not.toContain('private.person@example.com');
  });

  it('returns a file whose rows are all invalid as a result, not an error', async () => {
    const response = await upload('email\nfoo@\nbar@\n', 'leads.csv');

    expect(response.status).toBe(200);
    expect(dataOf<ParsedUpload>(response).counts).toEqual({
      rows: 2,
      valid: 0,
      invalid: 2,
      duplicates: 0,
    });
  });

  it('caps the problem lists at 100 entries but keeps the counts exact', async () => {
    const rows = Array.from({ length: 150 }, (_unused, i) => `broken-${i}@`);
    const repeats = Array.from({ length: 120 }, () => 'ada@example.com');

    const result = dataOf<ParsedUpload>(
      await upload(['email', 'ada@example.com', ...rows, ...repeats].join('\n'), 'leads.csv'),
    );

    expect(result.counts).toEqual({ rows: 271, valid: 1, invalid: 150, duplicates: 120 });
    expect(result.invalid).toHaveLength(100);
    expect(result.duplicates).toHaveLength(100);
    expect(result.truncated).toEqual({ invalid: true, duplicates: true });
  });

  describe('limits', () => {
    it('accepts exactly the maximum number of addresses', async () => {
      const rows = Array.from({ length: 500 }, (_unused, i) => `lead-${i}@example.com`);

      const response = await upload(`email\n${rows.join('\n')}\n`, 'leads.csv');

      expect(response.status).toBe(200);
      expect(dataOf<ParsedUpload>(response).counts.valid).toBe(500);
    });

    it('refuses one more than the maximum, saying how many it found and the limit', async () => {
      const rows = Array.from({ length: 501 }, (_unused, i) => `lead-${i}@example.com`);

      const response = await upload(`email\n${rows.join('\n')}\n`, 'leads.csv');

      expect(response.status).toBe(422);
      expect(errorOf(response)).toMatchObject({
        code: 'TOO_MANY_RECIPIENTS',
        message: 'The file has 501 addresses. One campaign can have at most 500.',
      });
    });

    it('counts unique valid addresses against the limit, not rows', async () => {
      const rows = Array.from({ length: 800 }, (_unused, i) => `lead-${i % 400}@example.com`);

      const response = await upload(`email\n${rows.join('\n')}\n`, 'leads.csv');

      expect(response.status).toBe(200);
      expect(dataOf<ParsedUpload>(response).counts).toMatchObject({ valid: 400, duplicates: 400 });
    });

    it('refuses a file over the size limit with 413', async () => {
      const oversized = Buffer.alloc(config.limits.maxUploadBytes + 1, 'a');

      const response = await upload(oversized, 'leads.csv');

      expect(response.status).toBe(413);
      expect(errorOf(response).code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('accepts a file just under the size limit', async () => {
      const line = 'lead@example.com\n';
      const content = `email\n${line.repeat(Math.floor((config.limits.maxUploadBytes - 10) / line.length))}`;

      const response = await upload(content, 'leads.csv');

      expect(response.status).toBe(200);
      expect(dataOf<ParsedUpload>(response).counts.valid).toBe(1);
    });
  });

  describe('files it refuses', () => {
    it.each(['leads.xlsx', 'leads.pdf', 'leads.exe', 'leads.csv.html', 'leads'])(
      'refuses %s with 415, whatever it contains',
      async (filename) => {
        const response = await upload('email\nada@example.com\n', filename);

        expect(response.status).toBe(415);
        expect(errorOf(response).code).toBe('UNSUPPORTED_FILE_TYPE');
      },
    );

    it('judges the content, not the name: a binary file called .csv is refused', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

      const response = await upload(png, 'leads.csv');

      expect(response.status).toBe(422);
      expect(errorOf(response).code).toBe('INVALID_FILE');
    });

    it('does not trust the declared content type either', async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post(ENDPOINT)
        .attach('file', Buffer.from('email\nada@example.com\n'), {
          filename: 'leads.csv',
          contentType: 'application/x-msdownload',
        });

      // Accepted: it really is CSV text. The declared type is ignored both ways.
      expect(response.status).toBe(200);
    });

    it.each([
      ['an empty file', '', /empty/],
      ['a file with no addresses', 'name,phone\nAda,555\n', /No email addresses/],
    ])('refuses %s with 422 and a message for the user', async (_label, content, message) => {
      const response = await upload(content, 'leads.csv');

      expect(response.status).toBe(422);
      expect(errorOf(response)).toMatchObject({ code: 'INVALID_FILE' });
      expect(errorOf(response).message).toMatch(message);
    });
  });

  describe('malformed requests', () => {
    it('asks for a file when none is attached', async () => {
      const { agent } = await loginAs(app);

      const response = await agent.post(ENDPOINT);

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path: 'file', message: 'Attach a .csv or .txt file in the "file" field' },
      ]);
    });

    it('refuses a file sent in a differently named field', async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post(ENDPOINT)
        .attach('upload', Buffer.from('a@example.com'), 'a.csv');

      expect(response.status).toBe(400);
    });

    it('refuses two files', async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post(ENDPOINT)
        .attach('file', Buffer.from('a@example.com'), 'a.csv')
        .attach('file', Buffer.from('b@example.com'), 'b.csv');

      expect(response.status).toBe(400);
    });

    it('refuses extra form fields', async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post(ENDPOINT)
        .field('userId', 'someone-else')
        .attach('file', Buffer.from('a@example.com'), 'a.csv');

      expect(response.status).toBe(400);
    });

    it('treats a JSON body as "no file", not as a file', async () => {
      const { agent } = await loginAs(app);

      const response = await agent.post(ENDPOINT).send({ file: 'email\nada@example.com' });

      expect(response.status).toBe(422);
    });
  });

  describe('access', () => {
    it('requires a session', async () => {
      const response = await request(app)
        .post(ENDPOINT)
        .attach('file', Buffer.from('email\nada@example.com\n'), 'leads.csv');

      expect(response.status).toBe(401);
    });

    it('refuses an upload posted from another site', async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post(ENDPOINT)
        .set('Origin', 'https://evil.example.com')
        .attach('file', Buffer.from('email\nada@example.com\n'), 'leads.csv');

      expect(response.status).toBe(403);
    });
  });

  it('reads a file with a path in its name without touching the filesystem', async () => {
    const response = await upload('email\nada@example.com\n', '../../../etc/passwd.csv');

    expect(response.status).toBe(200);
    expect(dataOf<ParsedUpload>(response).valid).toEqual(['ada@example.com']);
  });
});
