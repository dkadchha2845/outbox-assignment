// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The hosted dashboard's routing (`frontend/vercel.json`), checked here
 * because nothing else reads it before a deployment does.
 *
 * The dashboard and the API are one origin to the browser: `/api` and `/auth`
 * are passed on to the API, and every other address is the application. The
 * session cookie is `SameSite=Lax` and belongs to whichever host set it, so
 * an API the browser reached on a host of its own could sign nobody in here
 * (docs/DEPLOYMENT.md).
 */
interface Rewrite {
  source: string;
  destination: string;
}

const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as {
  buildCommand: string;
  rewrites: Rewrite[];
};

const proxied = config.rewrites.filter(({ destination }) => /^https?:/.test(destination));

describe('the hosted routing', () => {
  it('passes /api and /auth to the API, each to the same path', () => {
    expect(proxied.map(({ source }) => source)).toEqual(['/api/:path*', '/auth/:path*']);

    for (const { source, destination } of proxied) {
      expect(new URL(destination).pathname).toBe(source);
    }
  });

  it('sends both to one API, over https', () => {
    const origins = new Set(proxied.map(({ destination }) => new URL(destination).origin));

    expect(origins.size).toBe(1);
    expect([...origins][0]).toMatch(/^https:\/\//);
  });

  it('passes on nothing else, least of all the queue dashboard', () => {
    // /admin has its own password and its own origin rule, written for the
    // API's host. It is not to be reachable from the dashboard's.
    expect(proxied).toHaveLength(2);
  });

  it('serves the application for every other address, as the last rule', () => {
    // The first rule that matches wins: ahead of the others, this one would
    // answer /api with a page, and without it /login is a 404 on a reload or
    // on the way back from Google.
    expect(config.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/index.html' });
    expect(config.rewrites).toHaveLength(proxied.length + 1);
  });

  it('builds a bundle that calls its own origin, whatever the project has set', () => {
    // A VITE_API_BASE_URL left in the hosting project would send the browser
    // straight to the API's host again, past the rules above.
    expect(config.buildCommand).toBe('VITE_API_BASE_URL= npm run build');
  });
});
