/**
 * How connecting Slack ended. Slack sends the browser back to the API, and
 * the API sends it on to the dashboard with the outcome in the address:
 * `/?slack=connected`, or `/?slack=error&reason=<code>` with one of the codes
 * in docs/SLACK.md, section 3.
 *
 * The parameters are only ever used to look up one of these sentences. They
 * are never shown themselves: an address is something anyone can make a link
 * to, and text taken from it would let them put words on this page.
 */
export type SlackOutcome = { kind: 'connected' } | { kind: 'error'; message: string };

const MESSAGES: Record<string, string> = {
  not_configured: 'Slack is not set up on this server, so it could not be connected.',
  invalid_state:
    'That connection did not start in this browser, or took longer than ten minutes. Please try again.',
  user_mismatch:
    'The connection was started from a different account than the one signed in here, so it was not saved.',
  access_denied: 'Slack was not connected: the request was declined on Slack’s screen.',
  exchange_failed: 'Slack did not confirm the connection. Please try again.',
  invalid_webhook: 'Slack answered with an address that cannot be used. Please try again.',
  server_error: 'Something went wrong on our side while connecting Slack. Please try again.',
};

const UNKNOWN = 'Slack was not connected. Please try again.';

/** The two parameters the API's redirect carries. */
const PARAMETERS = ['slack', 'reason'] as const;

/** The outcome an address carries, or null if it carries none it can be sure of. */
export function readSlackOutcome(search: string): SlackOutcome | null {
  const params = new URLSearchParams(search);
  const slack = params.get('slack');
  if (slack === 'connected') return { kind: 'connected' };
  if (slack !== 'error') return null;
  const reason = params.get('reason') ?? '';
  return {
    kind: 'error',
    message: Object.hasOwn(MESSAGES, reason) ? (MESSAGES[reason] ?? UNKNOWN) : UNKNOWN,
  };
}

/** Whether an address says anything about Slack at all, understood or not. */
export const mentionsSlackOutcome = (search: string): boolean =>
  new URLSearchParams(search).has('slack');

/** The query string with the outcome taken out and everything else as it was. */
export function withoutSlackOutcome(search: string): string {
  const params = new URLSearchParams(search);
  for (const name of PARAMETERS) params.delete(name);
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}

/** The query string with nothing but the outcome: what `/` hands on to the page it redirects to. */
export function onlySlackOutcome(search: string): string {
  const from = new URLSearchParams(search);
  if (!from.has('slack')) return '';
  const kept = new URLSearchParams();
  for (const name of PARAMETERS) {
    const value = from.get(name);
    if (value !== null) kept.set(name, value);
  }
  return `?${kept.toString()}`;
}
