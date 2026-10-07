import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, onUnauthorized } from './api';

/** What `fetch` was last called with. */
let calls: { url: string; init: RequestInit }[] = [];

const respondWith = (make: () => Response | Promise<Response>) => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve().then(make);
    }),
  );
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const failure = async (call: Promise<unknown>): Promise<ApiError> => {
  const error: unknown = await call.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
  return error;
};
const headersOf = (init: RequestInit) => init.headers as Record<string, string>;

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a successful response', () => {
  it('resolves with the data of the envelope', async () => {
    respondWith(() => json(200, { success: true, data: { id: 'u1', name: 'Oliver' } }));

    expect(await api.get('/api/auth/me')).toEqual({ id: 'u1', name: 'Oliver' });
  });

  it('gives a list with its pagination', async () => {
    const meta = { page: 2, pageSize: 25, total: 60, totalPages: 3 };
    respondWith(() => json(200, { success: true, data: [{ id: 'a' }, { id: 'b' }], meta }));

    expect(await api.getPage('/api/emails/sent', { query: { page: 2 } })).toEqual({
      items: [{ id: 'a' }, { id: 'b' }],
      meta,
    });
  });

  it('resolves with nothing for 204', async () => {
    respondWith(() => new Response(null, { status: 204 }));

    expect(await api.post('/api/auth/logout')).toBeUndefined();
  });

  it('accepts 201 as well as 200', async () => {
    respondWith(() => json(201, { success: true, data: { campaignId: 'c1' } }));

    expect(await api.post('/api/emails/schedule', {})).toEqual({ campaignId: 'c1' });
  });
});

describe('what is sent', () => {
  it('always sends the session cookie, and asks for JSON', async () => {
    respondWith(() => json(200, { success: true, data: null }));

    await api.get('/api/senders');

    expect(calls[0]?.init.credentials).toBe('include');
    expect(calls[0]?.init.method).toBe('GET');
    expect(headersOf(calls[0]?.init ?? {}).Accept).toBe('application/json');
    // A read has no body, so it claims no content type.
    expect(headersOf(calls[0]?.init ?? {})['Content-Type']).toBeUndefined();
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('sends a body as JSON, with the headers it was given', async () => {
    respondWith(() => json(201, { success: true, data: {} }));

    await api.post(
      '/api/emails/schedule',
      { subject: 'Hello', recipients: ['a@example.com'] },
      { headers: { 'Idempotency-Key': 'key-1' } },
    );

    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe('{"subject":"Hello","recipients":["a@example.com"]}');
    expect(headersOf(calls[0]?.init ?? {})).toMatchObject({
      'Content-Type': 'application/json',
      'Idempotency-Key': 'key-1',
    });
  });

  it('sends a form as a form, and leaves its content type to the browser', async () => {
    respondWith(() => json(200, { success: true, data: {} }));
    const form = new FormData();
    form.set('file', new Blob(['a@example.com']), 'list.csv');

    await api.post('/api/emails/recipients/parse', form);

    expect(calls[0]?.init.body).toBe(form);
    expect(headersOf(calls[0]?.init ?? {})['Content-Type']).toBeUndefined();
  });

  it('writes query parameters into the address, escaped, and leaves out the empty ones', async () => {
    respondWith(() => json(200, { success: true, data: [] }));

    await api.get('/api/search/emails', {
      query: { q: 'acme & co', page: 2, status: undefined, senderId: null, from: '', exact: false },
    });

    expect(calls[0]?.url).toBe('/api/search/emails?q=acme+%26+co&page=2&exact=false');
  });

  it('passes on a signal, so that a request can be cancelled', async () => {
    respondWith(() => json(200, { success: true, data: null }));
    const controller = new AbortController();

    await api.get('/api/emails/counts', { signal: controller.signal });

    expect(calls[0]?.init.signal).toBe(controller.signal);
  });
});

describe('an error response', () => {
  it('rejects with the code, message, details and request ID the API gave', async () => {
    respondWith(() =>
      json(422, {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'body.hourlyLimit: must be at most 200 for this sender',
          details: [{ path: 'body.hourlyLimit', message: 'must be at most 200 for this sender' }],
          requestId: 'req-123',
        },
      }),
    );

    const error = await failure(api.post('/api/emails/schedule', {}));

    expect(error).toMatchObject({
      name: 'ApiError',
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'body.hourlyLimit: must be at most 200 for this sender',
      requestId: 'req-123',
      isRetryable: false,
      isUnauthenticated: false,
    });
    expect(error.detailFor('body.hourlyLimit')).toBe('must be at most 200 for this sender');
    expect(error.detailFor('body.subject')).toBeUndefined();
  });

  it('reads how long to wait from Retry-After', async () => {
    respondWith(() =>
      json(
        429,
        { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests.' } },
        { 'Retry-After': '12', 'X-Request-Id': 'req-9' },
      ),
    );

    const error = await failure(api.get('/api/senders'));

    expect(error).toMatchObject({ status: 429, retryAfterSeconds: 12, requestId: 'req-9' });
    expect(error.isRetryable).toBe(true);
  });

  it.each([
    [503, 'SEARCH_UNAVAILABLE', true],
    [500, 'INTERNAL_ERROR', true],
    [404, 'NOT_FOUND', false],
    [409, 'IDEMPOTENCY_KEY_REUSED', false],
    [403, 'ORIGIN_NOT_ALLOWED', false],
  ])('%i %s: worth retrying is %s', async (status, code, retryable) => {
    respondWith(() => json(status, { success: false, error: { code, message: 'x' } }));

    expect((await failure(api.get('/api/anything'))).isRetryable).toBe(retryable);
  });
});

describe('a response that is not what the API sends', () => {
  it("turns a proxy's HTML error page into an ApiError, without showing the page", async () => {
    respondWith(
      () => new Response('<html><body>502 Bad Gateway nginx/1.2</body></html>', { status: 502 }),
    );

    const error = await failure(api.get('/api/senders'));

    expect(error).toMatchObject({ status: 502, code: 'BAD_RESPONSE', isRetryable: true });
    expect(error.message).not.toMatch(/nginx|html/i);
  });

  it('does not take a 200 that is not an envelope for data', async () => {
    respondWith(() => new Response('<!doctype html><title>App</title>', { status: 200 }));

    expect(await failure(api.get('/api/senders'))).toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('does not take an error status with a success body for data', async () => {
    respondWith(() => json(500, { success: true, data: { leaked: true } }));

    expect(await failure(api.get('/api/senders'))).toMatchObject({
      status: 500,
      code: 'BAD_RESPONSE',
    });
  });

  it('rejects when the body is cut short', async () => {
    respondWith(() => new Response('{"success":true,"data":{"id"', { status: 200 }));

    expect(await failure(api.get('/api/senders'))).toMatchObject({ code: 'BAD_RESPONSE' });
  });
});

describe('no response at all', () => {
  it('rejects with NETWORK_ERROR, in words a person can act on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );

    const error = await failure(api.get('/api/senders'));

    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR', isRetryable: true });
    expect(error.message).toBe('Could not reach the server. Check your connection and try again.');
  });

  it('lets a cancelled request stay cancelled, and does not call it an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))),
    );

    const thrown: unknown = await api.get('/api/senders').catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(DOMException);
    expect(thrown).not.toBeInstanceOf(ApiError);
  });
});

describe('401', () => {
  const unauthenticated = () =>
    json(401, {
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'You need to log in to do that.' },
    });

  it('rejects like any other error, and says the session is over', async () => {
    respondWith(unauthenticated);

    const error = await failure(api.get('/api/emails/sent'));

    expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED', isUnauthenticated: true });
    expect(error.isRetryable).toBe(false);
  });

  it('tells every listener, once for each such response', async () => {
    respondWith(unauthenticated);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = onUnauthorized(first);
    const stopSecond = onUnauthorized(second);

    await failure(api.get('/api/emails/sent'));
    await failure(api.post('/api/slack/test'));

    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
    stopFirst();
    stopSecond();
  });

  it('stops telling a listener that has stopped listening', async () => {
    respondWith(unauthenticated);
    const listener = vi.fn();
    const stop = onUnauthorized(listener);
    stop();

    await failure(api.get('/api/emails/sent'));

    expect(listener).not.toHaveBeenCalled();
  });

  it('says nothing for other failures', async () => {
    const listener = vi.fn();
    const stop = onUnauthorized(listener);
    respondWith(() =>
      json(403, { success: false, error: { code: 'ORIGIN_NOT_ALLOWED', message: 'x' } }),
    );
    await failure(api.post('/api/slack/test'));
    respondWith(() => json(200, { success: true, data: null }));
    await api.get('/api/senders');

    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});
