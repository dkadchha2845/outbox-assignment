import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  configuredMailbox,
  createEtherealProvisioner,
  MailboxProvisioningError,
} from '../../../src/modules/senders/ethereal.provisioner.js';

/**
 * These run the real provisioner, with the real `fetch`, against a local HTTP
 * server that answers the way Ethereal's account endpoint does. They prove how
 * the answer is read and how failures are reported. That the real endpoint
 * answers this way is proved by the live test (ethereal.live.test.ts).
 */

const PASSWORD = 'kq8Xn3vRz7pLm2Wd';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

describe('the Ethereal provisioner', () => {
  let server: Server;
  let apiUrl: string;
  let handler: Handler;
  const requests: { method: string; url: string; body: string }[] = [];
  let created = 0;

  const account = (n: number) => ({
    status: 'success',
    user: `Maud.Kessler${n}@ethereal.email`,
    pass: `${PASSWORD}${n}`,
    smtp: { host: 'smtp.ethereal.email', port: 587, secure: false },
    imap: { host: 'imap.ethereal.email', port: 993, secure: true },
    web: 'https://ethereal.email',
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      req.on('end', () => {
        requests.push({ method: req.method ?? '', url: req.url ?? '', body });
        handler(req, res, body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    requests.length = 0;
    created = 0;
    handler = (_req, res) => {
      created += 1;
      json(res, 200, account(created));
    };
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** The error a failed provision rejects with. */
  const failure = async (options: { timeoutMs?: number } = {}): Promise<Error> => {
    const provisioner = createEtherealProvisioner({ apiUrl, ...options });
    return provisioner.provision().then(
      () => {
        throw new Error('Expected provisioning to fail.');
      },
      (error: unknown) => error as Error,
    );
  };

  it('asks the account endpoint for a new account and returns it as a mailbox', async () => {
    const mailbox = await createEtherealProvisioner({ apiUrl: `${apiUrl}/` }).provision();

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/user' });
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({
      requestor: 'reachinbox-scheduler',
      version: '1',
    });
    expect(mailbox).toEqual({
      email: 'Maud.Kessler1@ethereal.email',
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: 'Maud.Kessler1@ethereal.email',
      smtpPass: `${PASSWORD}1`,
    });
  });

  it('creates a separate account on every call, never a remembered one', async () => {
    const provisioner = createEtherealProvisioner({ apiUrl });

    const first = await provisioner.provision();
    const second = await provisioner.provision();

    expect(requests).toHaveLength(2);
    expect(second.email).not.toBe(first.email);
    expect(second.smtpPass).not.toBe(first.smtpPass);
  });

  it('sends nothing about the user or the application to the provider', async () => {
    await createEtherealProvisioner({ apiUrl }).provision();

    expect(Object.keys(JSON.parse(requests[0]?.body ?? '') as object)).toEqual([
      'requestor',
      'version',
    ]);
  });

  describe('reports a failure, with a reason and no secret, when', () => {
    it('the provider answers with an error status', async () => {
      handler = (_req, res) => json(res, 503, { status: 'error', error: 'Service overloaded' });

      const error = await failure();

      expect(error).toBeInstanceOf(MailboxProvisioningError);
      expect(error.message).toBe(
        'Could not create an Ethereal mailbox: the provider answered HTTP 503',
      );
    });

    it('the provider answers 200 but says it failed', async () => {
      handler = (_req, res) => json(res, 200, { status: 'error', error: 'Rate limited' });

      expect((await failure()).message).toMatch(/unexpected answer \(status/);
    });

    it('the answer is not JSON', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>Bad gateway</html>');
      };

      expect((await failure()).message).toMatch(/did not answer with JSON/);
    });

    it('the answer is missing a field, without repeating the password it did contain', async () => {
      handler = (_req, res) => {
        const { smtp: _smtp, ...rest } = account(1);
        json(res, 200, rest);
      };

      const error = await failure();

      expect(error.message).toBe('Could not create an Ethereal mailbox: unexpected answer (smtp)');
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(PASSWORD);
    });

    it('the provider does not answer in time', async () => {
      handler = () => {
        // Never answers.
      };

      const startedAt = Date.now();
      const error = await failure({ timeoutMs: 150 });

      expect(error.message).toBe('Could not create an Ethereal mailbox: no answer within 150 ms');
      expect(Date.now() - startedAt).toBeLessThan(2000);
    });

    it('the provider cannot be reached', async () => {
      const closed = createEtherealProvisioner({ apiUrl: 'http://127.0.0.1:1' });

      await expect(closed.provision()).rejects.toThrow(
        'Could not create an Ethereal mailbox: the provider could not be reached',
      );
    });

    it('the provider redirects somewhere else, which is not followed', async () => {
      handler = (req, res) => {
        if (req.url === '/user') {
          res.writeHead(307, { Location: `${apiUrl}/elsewhere` });
          res.end();
          return;
        }
        // Where the redirect points answers like a real account endpoint would.
        json(res, 200, account(1));
      };

      expect((await failure()).message).toMatch(/could not be reached/);
      expect(requests.map((request) => request.url)).toEqual(['/user']);
    });
  });
});

describe('configuredMailbox', () => {
  const ethereal = { host: 'smtp.ethereal.email', port: 587 };

  it('is null when no account is configured', () => {
    expect(configuredMailbox({ ...ethereal, defaultAccount: null })).toBeNull();
  });

  it('describes the configured account, using STARTTLS on the submission port', () => {
    expect(
      configuredMailbox({
        ...ethereal,
        defaultAccount: { user: 'own.account@ethereal.email', pass: 'own-pass' },
      }),
    ).toEqual({
      email: 'own.account@ethereal.email',
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: 'own.account@ethereal.email',
      smtpPass: 'own-pass',
    });
  });

  it('uses TLS from the start on port 465', () => {
    const mailbox = configuredMailbox({
      host: 'smtp.ethereal.email',
      port: 465,
      defaultAccount: { user: 'own.account@ethereal.email', pass: 'own-pass' },
    });

    expect(mailbox?.smtpSecure).toBe(true);
  });
});
