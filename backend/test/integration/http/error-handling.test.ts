import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorHandler, notFoundHandler } from '../../../src/http/middleware/error-handler.js';
import { validated } from '../../../src/http/middleware/validate.js';
import { sendSuccess } from '../../../src/http/envelope.js';
import { conflict } from '../../../src/lib/errors.js';
import { createTestApp } from '../../helpers/app.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createUser } from '../../helpers/factories.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { createDatabase } from '../../../src/db/client.js';

/**
 * A small app that uses the real middleware, with routes that fail in each way
 * a real route can. The application's own wiring is tested further down.
 */
function appThatFails(db?: ReturnType<typeof useTestDatabase>): {
  app: Express;
  reported: unknown[];
} {
  const reported: unknown[] = [];
  const app = express();
  app.use(express.json({ limit: '1kb' }));

  app.get('/app-error', () => {
    throw conflict('That sender already exists.');
  });
  app.get('/bug', () => {
    throw new TypeError("Cannot read properties of undefined (reading 'id')");
  });
  app.get('/async-bug', async () => {
    await Promise.resolve();
    throw new Error('SELECT * FROM users WHERE password = hunter2');
  });
  app.get('/rejected-promise', () => Promise.reject(new Error('rejected')));
  app.get('/late', (_req, res) => {
    res.write('partial');
    throw new Error('after headers were sent');
  });
  app.post('/duplicate-user', async (_req, res) => {
    if (!db) throw new Error('no database');
    await createUser(db, { email: 'taken@example.com' });
    sendSuccess(res, { created: true }, { status: 201 });
  });
  app.get('/database-down', async () => {
    const unreachable = createDatabase({
      url: 'postgresql://nobody:nothing@127.0.0.1:1/nowhere',
    });
    try {
      await unreachable.user.findMany();
    } finally {
      await unreachable.$disconnect();
    }
  });

  const emailParams = z.object({ id: z.uuid() });
  const listQuery = z.object({ page: z.coerce.number().int().min(1).default(1) });
  const scheduleBody = z.object({
    subject: z.string().trim().min(1),
    hourlyLimit: z.number().int().min(1).max(200),
  });
  app.post(
    '/emails/:id',
    validated({ params: emailParams, query: listQuery, body: scheduleBody }, (input, _req, res) => {
      sendSuccess(res, input);
    }),
  );

  app.use(notFoundHandler());
  app.use(
    errorHandler({
      reportUnexpected: (error) => {
        reported.push(error);
      },
    }),
  );
  return { app, reported };
}

const VALID_ID = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';

describe('error handling', () => {
  const db = useTestDatabase();

  describe('the error envelope', () => {
    it('is used for an error the application raised on purpose', async () => {
      const { app, reported } = appThatFails();

      const response = await request(app).get('/app-error');

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        success: false,
        error: { code: 'CONFLICT', message: 'That sender already exists.' },
      });
      expect(reported).toEqual([]);
    });

    it('is used for a route that does not exist', async () => {
      const { app } = appThatFails();

      const response = await request(app).delete('/nothing/here');

      expect(response.status).toBe(404);
      expect(errorOf(response)).toEqual({
        code: 'NOT_FOUND',
        message: 'Route DELETE /nothing/here not found.',
      });
    });
  });

  describe('unexpected errors', () => {
    it.each(['/bug', '/async-bug', '/rejected-promise'])(
      '%s returns a generic 500 and reports the real error',
      async (path) => {
        const { app, reported } = appThatFails();

        const response = await request(app).get(path);

        expect(response.status).toBe(500);
        expect(response.body).toEqual({
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Something went wrong on our side. Please try again.',
          },
        });
        expect(reported).toHaveLength(1);
        expect(reported[0]).toBeInstanceOf(Error);
      },
    );

    it('never leaks the message, the stack, or a file path', async () => {
      const { app } = appThatFails();

      const responses = await Promise.all(
        ['/bug', '/async-bug', '/rejected-promise'].map((path) => request(app).get(path)),
      );

      for (const response of responses) {
        expect(response.text).not.toMatch(/hunter2|SELECT|Cannot read|rejected|\.ts|\.js|at /);
        expect(response.text).not.toContain('stack');
      }
    });

    it('does not try to send a second response once one has started', async () => {
      const { app } = appThatFails();

      // The connection is cut; the client must not receive an error envelope
      // appended to the partial body.
      await expect(request(app).get('/late')).rejects.toThrow();
    });
  });

  describe('database errors', () => {
    it('turns a real unique violation into 409 without leaking the query', async () => {
      const { app, reported } = appThatFails(db);
      await request(app).post('/duplicate-user').expect(201);

      const response = await request(app).post('/duplicate-user');

      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('CONFLICT');
      expect(response.text).not.toMatch(/users_email_key|taken@example\.com|invocation|prisma/i);
      expect(reported).toEqual([]);
    });

    it('turns a real unreachable database into 503 with Retry-After', async () => {
      const { app, reported } = appThatFails();

      const response = await request(app).get('/database-down');

      expect(response.status).toBe(503);
      expect(response.headers['retry-after']).toBe('5');
      expect(errorOf(response).code).toBe('SERVICE_UNAVAILABLE');
      expect(response.text).not.toMatch(/127\.0\.0\.1|nobody|reach database/);
      expect(reported).toHaveLength(1);
    });
  });

  describe('request validation', () => {
    it('gives the handler parsed, typed input when the request is valid', async () => {
      const { app } = appThatFails();

      const response = await request(app)
        .post(`/emails/${VALID_ID}?page=3`)
        .send({ subject: '  Hello  ', hourlyLimit: 50 });

      expect(response.status).toBe(200);
      expect(dataOf(response)).toEqual({
        params: { id: VALID_ID },
        query: { page: 3 },
        body: { subject: 'Hello', hourlyLimit: 50 },
      });
    });

    it('reports every problem in body, query, and params in one 422', async () => {
      const { app, reported } = appThatFails();

      const response = await request(app)
        .post('/emails/not-a-uuid?page=0')
        .send({ subject: '   ', hourlyLimit: 500 });

      expect(response.status).toBe(422);
      expect(errorOf(response).code).toBe('VALIDATION_ERROR');
      const paths = (errorOf(response).details ?? []).map((detail) => detail.path);
      expect(paths).toEqual(['body.subject', 'body.hourlyLimit', 'query.page', 'params.id']);
      expect(reported).toEqual([]);
    });

    it('rejects a missing body with 422, not a crash', async () => {
      const { app } = appThatFails();

      const response = await request(app).post(`/emails/${VALID_ID}`);

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe('body');
    });
  });

  describe('malformed requests', () => {
    it('answers invalid JSON with 400, without echoing the input', async () => {
      const { app } = appThatFails();

      const response = await request(app)
        .post(`/emails/${VALID_ID}`)
        .set('Content-Type', 'application/json')
        .send('{"subject": "secret-draft-text", ');

      expect(response.status).toBe(400);
      expect(errorOf(response)).toEqual({
        code: 'BAD_REQUEST',
        message: 'The request body is not valid JSON.',
      });
      expect(response.text).not.toContain('secret-draft-text');
    });

    it('answers an oversized body with 413', async () => {
      const { app } = appThatFails();

      const response = await request(app)
        .post(`/emails/${VALID_ID}`)
        .send({ subject: 'x'.repeat(5000), hourlyLimit: 1 });

      expect(response.status).toBe(413);
      expect(errorOf(response).code).toBe('PAYLOAD_TOO_LARGE');
    });
  });
});

describe('the application wiring', () => {
  it('routes unknown paths and malformed JSON through the same handler', async () => {
    const { app, unexpectedErrors } = createTestApp();

    const missing = await request(app).get('/api/nope');
    const malformed = await request(app)
      .post('/api/anything')
      .set('Content-Type', 'application/json')
      .send('{not json');

    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ success: false, error: { code: 'BAD_REQUEST' } });
    expect(unexpectedErrors).toEqual([]);
  });

  it('accepts a body up to the configured limit and rejects one beyond it', async () => {
    const { app } = createTestApp();

    const underLimit = await request(app)
      .post('/api/anything')
      .send({ blob: 'x'.repeat(1_000_000) });
    const overLimit = await request(app)
      .post('/api/anything')
      .send({ blob: 'x'.repeat(3_000_000) });

    expect(underLimit.status).toBe(404);
    expect(overLimit.status).toBe(413);
  });
});
