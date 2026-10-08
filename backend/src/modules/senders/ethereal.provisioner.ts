import { z } from 'zod';
import type { MailboxProvisioner, ProvisionedMailbox } from './mailbox-provisioner.js';

/**
 * Creates real Ethereal mailboxes.
 *
 * Ethereal (https://ethereal.email) is a mail service for testing: it accepts
 * mail over SMTP like any other server, delivers it to nobody, and shows it in
 * a web inbox. An account is created by one unauthenticated POST.
 *
 * Why this does not call Nodemailer's `createTestAccount()`: that function
 * remembers the first account it creates and returns the same one for the rest
 * of the process. Every sender would then share one mailbox, which is the
 * opposite of what a sender is (D-17). This makes the same request to the same
 * endpoint, once per mailbox, and adds a time limit, which the library call
 * does not have.
 */

/** Where Nodemailer itself creates Ethereal accounts. */
export const ETHEREAL_API_URL = 'https://api.nodemailer.com';

const DEFAULT_TIMEOUT_MS = 10_000;

/** What the endpoint answers with on success. Fields we do not use are ignored. */
const accountSchema = z.object({
  status: z.literal('success'),
  user: z.email(),
  pass: z.string().min(1),
  smtp: z.object({
    host: z.string().min(1),
    port: z.number().int().min(1).max(65_535),
    secure: z.boolean(),
  }),
});

/**
 * A mailbox could not be created. The message is safe to log; it never holds
 * the provider's response body, which on success contains a password.
 */
export class MailboxProvisioningError extends Error {
  constructor(reason: string, options: { cause?: unknown } = {}) {
    super(
      `Could not create an Ethereal mailbox: ${reason}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'MailboxProvisioningError';
  }
}

export interface EtherealProvisionerOptions {
  /** Overridden only by tests, to point at a local stand-in. */
  apiUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function createEtherealProvisioner(
  options: EtherealProvisionerOptions = {},
): MailboxProvisioner {
  const apiUrl = (options.apiUrl ?? ETHEREAL_API_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? fetch;

  return {
    async provision(): Promise<ProvisionedMailbox> {
      let response: Response;
      try {
        response = await doFetch(`${apiUrl}/user`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          // The endpoint asks who is calling. Nothing here identifies a user.
          body: JSON.stringify({ requestor: 'reachinbox-scheduler', version: '1' }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        throw new MailboxProvisioningError(
          timedOut ? `no answer within ${timeoutMs} ms` : 'the provider could not be reached',
          { cause: error },
        );
      }

      if (!response.ok) {
        throw new MailboxProvisioningError(`the provider answered HTTP ${response.status}`);
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        throw new MailboxProvisioningError('the provider did not answer with JSON', {
          cause: error,
        });
      }

      const account = accountSchema.safeParse(body);
      if (!account.success) {
        // Field names only. The body may hold a password and is not included.
        const fields = account.error.issues.map((issue) => issue.path.join('.') || 'body');
        throw new MailboxProvisioningError(
          `unexpected answer (${[...new Set(fields)].join(', ')})`,
        );
      }

      return {
        email: account.data.user,
        smtpHost: account.data.smtp.host,
        smtpPort: 465, // Hardcoded to 465 to bypass ISP blocks on port 587
        smtpSecure: true,
        smtpUser: account.data.user,
        smtpPass: account.data.pass,
      };
    },
  };
}

/**
 * The mailbox named by ETHEREAL_USER and ETHEREAL_PASS, if they are set. It
 * backs a user's first sender, so a reviewer who already has an Ethereal
 * account can watch mail arrive in an inbox they are logged in to.
 */
export function configuredMailbox(ethereal: {
  host: string;
  port: number;
  defaultAccount: { user: string; pass: string } | null;
}): ProvisionedMailbox | null {
  if (!ethereal.defaultAccount) return null;
  return {
    email: ethereal.defaultAccount.user,
    smtpHost: ethereal.host,
    smtpPort: ethereal.port,
    // Port 465 is TLS from the first byte; every other port starts in plain text and upgrades.
    smtpSecure: ethereal.port === 465,
    smtpUser: ethereal.defaultAccount.user,
    smtpPass: ethereal.defaultAccount.pass,
  };
}
