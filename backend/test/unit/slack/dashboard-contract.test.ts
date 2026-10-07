import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SLACK_CONNECT_FAILURES,
  SLACK_SERVER_ERROR,
} from '../../../src/modules/slack/slack.service.js';

/**
 * The backend and the dashboard share a contract, not code. One part of that
 * contract is a list of words: when connecting Slack fails, the API sends the
 * browser back with `?slack=error&reason=<code>`, and the dashboard has a
 * sentence for each code. A code the dashboard does not know gets a general
 * sentence, which is safe, and says less than it could. This reads the three
 * places the list is written, and fails when they differ.
 */
const fromRepositoryRoot = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8');

const sent = [...SLACK_CONNECT_FAILURES, SLACK_SERVER_ERROR].sort();

describe('the reasons a Slack connection can fail with', () => {
  it('each have a sentence in the dashboard, which has none for a reason that is never sent', () => {
    const source = fromRepositoryRoot('frontend/src/lib/slack-outcome.ts');
    const table = /const MESSAGES: Record<string, string> = \{([\s\S]*?)\n\};/.exec(source)?.[1];
    if (table === undefined)
      throw new Error('The MESSAGES table was not found in slack-outcome.ts');
    const known = [...table.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]).sort();

    expect(known).toEqual(sent);
  });

  it('are the ones documented', () => {
    const section = /\| Reason \| Meaning \|([\s\S]*?)\n\n/.exec(
      fromRepositoryRoot('docs/SLACK.md'),
    )?.[1];
    if (section === undefined) throw new Error('The table of reasons was not found in SLACK.md');
    const documented = [...section.matchAll(/^\| `([a-z_]+)` \|/gm)]
      .map((match) => match[1])
      .sort();

    expect(documented).toEqual(sent);
  });

  it('are words that can go into an address as they are', () => {
    for (const reason of sent) expect(reason).toMatch(/^[a-z_]+$/);
  });
});
