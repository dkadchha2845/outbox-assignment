import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { testCertificate } from './test-certificate.js';

/**
 * A small SMTP server for tests, on a local port, that can be told to
 * misbehave at any chosen point in the conversation.
 *
 * It exists to make failures happen on demand: a refusal at a given command,
 * silence, or the connection dropping at an exact moment, such as after the
 * message body has arrived and before the reply. A real mail server cannot be
 * asked to do that.
 *
 * It speaks enough of SMTP for one client, Nodemailer, to hold a normal
 * conversation: greeting, EHLO, AUTH PLAIN, MAIL FROM, RCPT TO, DATA, RSET,
 * QUIT. That the real server behaves the way this one does on the success
 * path is what the live Ethereal tests show.
 *
 * By default it speaks plain text, and the tests that use it in-process allow
 * the transport to log in without TLS. Started with `{ tls: true }` it speaks
 * TLS from the first byte (as port 465 does), with a certificate made for the
 * test run. That is for tests that start the real worker process, which will
 * not send a password without TLS and has no switch to make it.
 */

/** A point in the conversation where the server's behavior can be changed. */
export type SmtpStage =
  | 'greeting'
  | 'EHLO'
  | 'AUTH'
  | 'MAIL'
  | 'RCPT'
  | 'DATA'
  /** After the message body and its terminating line have been received. */
  | 'BODY'
  | 'QUIT';

/**
 * What to do at a stage instead of the normal reply:
 *   'drop'       close the connection without replying;
 *   'silent'     say nothing and keep the connection open;
 *   'accept-and-drop'  (at BODY only) keep the message, as a real server that
 *                had just stored it would, and close the connection before
 *                the confirmation can be read;
 *   other text   send it as the reply (for example '451 4.3.0 Try later') and carry on.
 */
export type SmtpBehavior = string;

export interface SmtpSession {
  /** Every command line received, in order. The AUTH argument is replaced by `<credentials>`. */
  commands: string[];
  /** The user and password the client logged in with, if it did. */
  auth: { user: string; pass: string } | null;
  /** Whether the client sent the message body (all of it, terminator included). */
  bodyReceived: boolean;
}

export interface ReceivedMessage {
  from: string;
  to: string[];
  /** The message as received, with SMTP's dot-stuffing undone. */
  raw: string;
}

export interface ScriptedSmtpServer {
  host: string;
  port: number;
  /** True when the server speaks TLS from the first byte. Goes in the sender's `smtpSecure`. */
  secure: boolean;
  /**
   * The server's certificate file, when it speaks TLS. A process started with
   * `NODE_EXTRA_CA_CERTS` set to this path trusts the server.
   */
  caFile: string | null;
  /** One per connection the server has accepted, in order. */
  sessions: SmtpSession[];
  /** Messages the server accepted (replied 250 to). */
  accepted: ReceivedMessage[];
  /** How many times a complete message body arrived, accepted or not. */
  bodiesReceived: () => number;
  /** Connections currently open. */
  openConnections: () => number;
  /** The most connections that were ever open at the same moment since the last reset. */
  peakConnections: () => number;
  /**
   * Changes what the server does at a stage, from now on, or for the next
   * `times` occurrences. With `delayMs` a reply is sent only after that long,
   * which holds a conversation open at a known point. Pass the stage's normal
   * reply as `behavior` (see `NORMAL_REPLY`) to delay without changing it.
   */
  at: (
    stage: SmtpStage,
    behavior: SmtpBehavior,
    options?: { times?: number; delayMs?: number },
  ) => void;
  /** The login the server accepts. Anything else gets 535. */
  credentials: { user: string; pass: string };
  /** Back to a well-behaved server with nothing recorded. */
  reset: () => void;
  close: () => Promise<void>;
}

/** What the server says at each stage when nothing has been scripted. */
export const NORMAL_REPLY: Readonly<Record<SmtpStage, string>> = {
  greeting: '220 localhost ESMTP scripted test server',
  EHLO: '250-localhost\r\n250-8BITMIME\r\n250 AUTH PLAIN',
  AUTH: '235 2.7.0 Authentication successful',
  MAIL: '250 2.1.0 Sender OK',
  RCPT: '250 2.1.5 Recipient OK',
  DATA: '354 End data with <CR><LF>.<CR><LF>',
  BODY: '250 2.0.0 Accepted',
  QUIT: '221 2.0.0 Bye',
};

export const TEST_SMTP_CREDENTIALS = { user: 'sender@test.local', pass: 'correct-smtp-password' };

export async function startSmtpServer(
  options: { tls?: boolean } = {},
): Promise<ScriptedSmtpServer> {
  const sessions: SmtpSession[] = [];
  const accepted: ReceivedMessage[] = [];
  const sockets = new Set<Socket>();
  const overrides = new Map<
    SmtpStage,
    { behavior: SmtpBehavior; remaining: number; delayMs: number }
  >();
  let bodies = 0;
  let peak = 0;

  /** What was scripted for this occurrence of a stage, or undefined for the normal reply. */
  const overrideFor = (
    stage: SmtpStage,
  ): { behavior: SmtpBehavior; delayMs: number } | undefined => {
    const override = overrides.get(stage);
    if (!override) return undefined;
    override.remaining -= 1;
    if (override.remaining <= 0) overrides.delete(stage);
    return override;
  };

  const onConnection = (socket: Socket): void => {
    sockets.add(socket);
    peak = Math.max(peak, sockets.size);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});

    const session: SmtpSession = { commands: [], auth: null, bodyReceived: false };
    sessions.push(session);

    let buffer = '';
    let readingBody = false;
    let envelope: { from: string; to: string[] } = { from: '', to: [] };

    /**
     * Does what the script says at a stage. Returns the reply that was sent, or
     * null if the server dropped the connection or stayed silent.
     */
    const respond = (stage: SmtpStage, normalReply = NORMAL_REPLY[stage]): string | null => {
      const override = overrideFor(stage);
      if (override?.behavior === 'drop') {
        socket.destroy();
        return null;
      }
      if (override?.behavior === 'silent') return null;
      const reply = override?.behavior ?? normalReply;
      if (override && override.delayMs > 0) {
        setTimeout(() => {
          if (!socket.destroyed) socket.write(`${reply}\r\n`);
        }, override.delayMs);
      } else {
        socket.write(`${reply}\r\n`);
      }
      return reply;
    };

    const onCommand = (line: string): void => {
      const verb = line.split(/[ :]/)[0]?.toUpperCase() ?? '';
      session.commands.push(verb === 'AUTH' ? 'AUTH PLAIN <credentials>' : line);

      switch (verb) {
        case 'EHLO':
          respond('EHLO');
          return;
        case 'AUTH': {
          const [, , encoded = ''] = line.split(' ');
          const [, user = '', pass = ''] = Buffer.from(encoded, 'base64').toString().split('\0');
          session.auth = { user, pass };
          const valid = user === api.credentials.user && pass === api.credentials.pass;
          respond(
            'AUTH',
            valid ? NORMAL_REPLY.AUTH : '535 5.7.8 Authentication credentials invalid',
          );
          return;
        }
        case 'MAIL':
          envelope = { from: /<([^>]*)>/.exec(line)?.[1] ?? '', to: [] };
          respond('MAIL');
          return;
        case 'RCPT':
          if (respond('RCPT')?.startsWith('2')) envelope.to.push(/<([^>]*)>/.exec(line)?.[1] ?? '');
          return;
        case 'DATA':
          // Only a 3xx go-ahead means the client will now send the message.
          if (respond('DATA')?.startsWith('3')) readingBody = true;
          return;
        case 'RSET':
          socket.write('250 2.0.0 OK\r\n');
          return;
        case 'QUIT':
          if (respond('QUIT')) socket.end();
          return;
        default:
          socket.write('502 5.5.2 Command not recognized\r\n');
      }
    };

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');

      for (;;) {
        if (readingBody) {
          const end = buffer.startsWith('.\r\n') ? 0 : buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const raw = buffer.slice(0, end).replace(/\r\n\.\./g, '\r\n.');
          buffer = buffer.slice(end === 0 ? 3 : end + 5);
          readingBody = false;
          session.bodyReceived = true;
          bodies += 1;
          if (overrides.get('BODY')?.behavior === 'accept-and-drop') {
            // The server has the message. The client will never be told.
            overrideFor('BODY');
            accepted.push({ ...envelope, raw });
            socket.destroy();
            return;
          }
          // Otherwise a message counts as accepted only if the server said so with a 2xx.
          if (respond('BODY')?.startsWith('2')) accepted.push({ ...envelope, raw });
          continue;
        }
        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd === -1) return;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        onCommand(line);
      }
    });

    respond('greeting');
  };

  const certificate = options.tls ? testCertificate() : null;
  const server: Server = certificate
    ? createTlsServer({ key: certificate.key, cert: certificate.cert }, onConnection)
    : createServer(onConnection);
  // A client that gives up during the TLS handshake is not this server's problem.
  server.on('tlsClientError', () => {});

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const api: ScriptedSmtpServer = {
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    secure: certificate !== null,
    caFile: certificate?.certFile ?? null,
    sessions,
    accepted,
    bodiesReceived: () => bodies,
    openConnections: () => sockets.size,
    peakConnections: () => peak,
    at: (stage, behavior, options = {}) => {
      overrides.set(stage, {
        behavior,
        remaining: options.times ?? Number.POSITIVE_INFINITY,
        delayMs: options.delayMs ?? 0,
      });
    },
    credentials: { ...TEST_SMTP_CREDENTIALS },
    reset: () => {
      overrides.clear();
      sessions.length = 0;
      accepted.length = 0;
      bodies = 0;
      peak = 0;
      api.credentials = { ...TEST_SMTP_CREDENTIALS };
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };

  return api;
}

/**
 * Starts the scripted server for a test file and resets it before each test.
 * The server starts asynchronously, so it is handed out through a function.
 */
export function useSmtpServer(options: { tls?: boolean } = {}): () => ScriptedSmtpServer {
  let server: ScriptedSmtpServer | undefined;

  beforeAll(async () => {
    server = await startSmtpServer(options);
  });
  beforeEach(() => {
    server?.reset();
  });
  afterAll(async () => {
    await server?.close();
  });

  return () => {
    if (!server) throw new Error('The SMTP server has not started yet.');
    return server;
  };
}
