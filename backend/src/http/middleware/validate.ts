import type { Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { validationError, type ErrorDetail } from '../../lib/errors.js';

interface RequestSchemas<B, Q, P> {
  body?: z.ZodType<B>;
  query?: z.ZodType<Q>;
  params?: z.ZodType<P>;
}

interface ValidatedInput<B, Q, P> {
  body: B;
  query: Q;
  params: P;
}

/**
 * Wraps a route handler so that it only ever sees validated, typed input.
 *
 *   router.post('/things', validated({ body: createThingSchema }, async ({ body }, req, res) => {
 *     // `body` has the schema's output type; invalid requests never get here.
 *   }));
 *
 * Problems in the body, the query string, and the path parameters are collected
 * and reported together in one 422, each with a path such as `body.subject`,
 * so a form can show every error at once.
 */
export function validated<B = undefined, Q = undefined, P = undefined>(
  schemas: RequestSchemas<B, Q, P>,
  handler: (input: ValidatedInput<B, Q, P>, req: Request, res: Response) => Promise<void> | void,
): RequestHandler {
  return async (req, res) => {
    const problems: ErrorDetail[] = [];

    const parse = <T>(location: string, schema: z.ZodType<T> | undefined, value: unknown): T => {
      if (!schema) return undefined as T;
      const result = schema.safeParse(value);
      if (result.success) return result.data;
      for (const issue of result.error.issues) {
        problems.push({ path: [location, ...issue.path].join('.'), message: issue.message });
      }
      return undefined as T;
    };

    const input: ValidatedInput<B, Q, P> = {
      body: parse('body', schemas.body, req.body),
      query: parse('query', schemas.query, req.query),
      params: parse('params', schemas.params, req.params),
    };

    if (problems.length > 0) throw validationError(problems);

    await handler(input, req, res);
  };
}
