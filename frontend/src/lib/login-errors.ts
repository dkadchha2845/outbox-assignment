/**
 * What to tell someone whose sign-in was refused. The API sends them back to
 * `/login?error=<code>` with one of the codes in docs/AUTH.md, section 2.
 *
 * The parameter is only ever used to look up one of these sentences. It is
 * never shown itself: an address is something anyone can make a link to, and
 * text taken from it would let them put words on this page.
 */
const MESSAGES: Record<string, string> = {
  access_denied: 'Sign-in was cancelled. Choose "Login with Google" to try again.',
  oauth_state_mismatch:
    'That sign-in did not start in this browser, so it was not completed. Please try again.',
  login_expired: 'Sign-in took longer than ten minutes and expired. Please try again.',
  email_not_verified:
    'Google has not verified the email address of that account. Verify it with Google, then try again.',
  account_conflict:
    'That email address already belongs to an account that signs in with a different Google account.',
  oauth_failed: 'Google did not confirm the sign-in. Please try again.',
  not_configured: 'Sign-in with Google is not set up on this server.',
  server_error: 'Something went wrong on our side while signing you in. Please try again.',
};

const UNKNOWN = 'Sign-in did not complete. Please try again.';

/** The message for an `error` parameter, or null if there is none. */
export function loginErrorMessage(code: string | null): string | null {
  if (code === null || code === '') return null;
  return Object.hasOwn(MESSAGES, code) ? (MESSAGES[code] ?? UNKNOWN) : UNKNOWN;
}
