import { describe, expect, it } from 'vitest';
import {
  mentionsSlackOutcome,
  onlySlackOutcome,
  readSlackOutcome,
  withoutSlackOutcome,
} from './slack-outcome';

/** Every reason the API's redirect can carry (docs/SLACK.md, section 3). */
const REASONS = [
  'not_configured',
  'invalid_state',
  'user_mismatch',
  'access_denied',
  'exchange_failed',
  'invalid_webhook',
  'server_error',
];

describe('readSlackOutcome', () => {
  it('reads a connection', () => {
    expect(readSlackOutcome('?slack=connected')).toEqual({ kind: 'connected' });
  });

  it.each(REASONS)('has a sentence of its own for the reason %s', (reason) => {
    const outcome = readSlackOutcome(`?slack=error&reason=${reason}`);
    const fallback = readSlackOutcome('?slack=error');

    expect(outcome?.kind).toBe('error');
    expect(outcome).not.toEqual(fallback);
    // The code is the server's word for it, not the user's.
    expect(JSON.stringify(outcome)).not.toContain(reason);
  });

  it('says the same thing for each reason every time, and a different thing for each', () => {
    const messages = REASONS.map((reason) => readSlackOutcome(`?slack=error&reason=${reason}`));

    expect(new Set(messages.map((outcome) => JSON.stringify(outcome))).size).toBe(REASONS.length);
  });

  it('calls a cancelled request what it is, without blame', () => {
    expect(readSlackOutcome('?slack=error&reason=access_denied')).toEqual({
      kind: 'error',
      message: 'Slack was not connected: the request was declined on Slack’s screen.',
    });
  });

  it.each([
    '?slack=error',
    '?slack=error&reason=',
    '?slack=error&reason=something_new',
    '?slack=error&reason=Call+0800+123+to+fix+this',
    '?slack=error&reason=%3Cimg+src%3Dx+onerror%3Dalert(1)%3E',
    '?slack=error&reason=constructor',
    '?slack=error&reason=__proto__',
  ])('gives one general sentence, and none of the address, for %s', (search) => {
    expect(readSlackOutcome(search)).toEqual({
      kind: 'error',
      message: 'Slack was not connected. Please try again.',
    });
  });

  it.each(['', '?q=slack', '?slack=', '?slack=yes', '?slack=CONNECTED', '?reason=access_denied'])(
    'reads nothing from "%s"',
    (search) => {
      expect(readSlackOutcome(search)).toBeNull();
    },
  );
});

describe('the address without the outcome, and with nothing else', () => {
  it('takes out both parameters and leaves the rest as it was', () => {
    expect(withoutSlackOutcome('?slack=error&reason=access_denied')).toBe('');
    expect(withoutSlackOutcome('?q=acme&slack=connected&page=2')).toBe('?q=acme&page=2');
    expect(withoutSlackOutcome('?q=acme')).toBe('?q=acme');
    expect(withoutSlackOutcome('')).toBe('');
  });

  it('knows an address that mentions Slack, whether or not it can be read', () => {
    expect(mentionsSlackOutcome('?slack=yes')).toBe(true);
    expect(mentionsSlackOutcome('?slack=connected')).toBe(true);
    expect(mentionsSlackOutcome('?q=slack&reason=access_denied')).toBe(false);
  });

  it('keeps only the outcome for the redirect from /', () => {
    expect(onlySlackOutcome('?slack=connected')).toBe('?slack=connected');
    expect(onlySlackOutcome('?slack=error&reason=access_denied&next=%2Fevil')).toBe(
      '?slack=error&reason=access_denied',
    );
    expect(onlySlackOutcome('?reason=access_denied&q=acme')).toBe('');
    expect(onlySlackOutcome('')).toBe('');
  });
});
