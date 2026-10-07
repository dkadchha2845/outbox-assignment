import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LOGIN_REFUSALS, LOGIN_SERVER_ERROR } from '../../../src/modules/auth/auth.service.js';

/**
 * When a login is refused the API sends the browser to `/login?error=<code>`,
 * and the login page has a sentence for each code. The two are written in
 * different workspaces, and a third time in the documentation. This reads all
 * three and fails when they differ (the same check as for Slack's reasons,
 * test/unit/slack/dashboard-contract.test.ts).
 */
const fromRepositoryRoot = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8');

const sent = [...LOGIN_REFUSALS, LOGIN_SERVER_ERROR].sort();

describe('the codes a login can be refused with', () => {
  it('each have a sentence on the login page, which has none for a code that is never sent', () => {
    const source = fromRepositoryRoot('frontend/src/lib/login-errors.ts');
    const table = /const MESSAGES: Record<string, string> = \{([\s\S]*?)\n\};/.exec(source)?.[1];
    if (table === undefined) throw new Error('The MESSAGES table was not found in login-errors.ts');
    const known = [...table.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]).sort();

    expect(known).toEqual(sent);
  });

  it('are the ones documented, and no others', () => {
    const table = /\| Code \| Meaning \|([\s\S]*?)\n\n/.exec(
      fromRepositoryRoot('docs/AUTH.md'),
    )?.[1];
    if (table === undefined) throw new Error('The table of codes was not found in AUTH.md');
    const documented = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]).sort();

    expect(documented).toEqual(sent);
  });
});
