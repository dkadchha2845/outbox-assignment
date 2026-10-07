import type { Config } from '../../src/config/index.js';
import type { Database } from '../../src/db/client.js';
import type { Prisma, Sender } from '../../src/generated/prisma/client.js';
import { createSecretBox } from '../../src/lib/crypto.js';
import { newId } from '../../src/lib/ids.js';
import {
  createSmtpTransport,
  type SmtpTransportOptions,
} from '../../src/modules/mail/smtp.transport.js';
import type { MailTransport } from '../../src/modules/mail/transport.js';
import {
  smtpPasswordContext,
  smtpPasswordReader,
} from '../../src/modules/senders/smtp-password.js';
import { createSender } from './factories.js';
import { TEST_SMTP_CREDENTIALS, type ScriptedSmtpServer } from './smtp-server.js';

/**
 * A sender whose mailbox is on the local scripted SMTP server, stored the way
 * a real one is: with its password encrypted under the application's key.
 */
export function createLocalSmtpSender(
  db: Database,
  config: Config,
  server: ScriptedSmtpServer,
  overrides: Partial<Prisma.SenderUncheckedCreateInput> = {},
): Promise<Sender> {
  const id = newId();
  return createSender(db, {
    id,
    email: 'oliver.brown@test.local',
    displayName: 'Oliver Brown',
    smtpHost: server.host,
    smtpPort: server.port,
    smtpSecure: server.secure,
    smtpUser: TEST_SMTP_CREDENTIALS.user,
    smtpPassEncrypted: createSecretBox(config.encryptionKey).encrypt(
      TEST_SMTP_CREDENTIALS.pass,
      smtpPasswordContext(id),
    ),
    ...overrides,
  });
}

/**
 * The real SMTP transport, reading passwords the way the worker process does.
 * The one difference from production wiring: it may log in without TLS,
 * because the local server offers none.
 */
export function localSmtpTransport(
  config: Config,
  options: Partial<SmtpTransportOptions> = {},
): MailTransport {
  return createSmtpTransport({
    readPassword: smtpPasswordReader(createSecretBox(config.encryptionKey)),
    requireTls: false,
    ...options,
  });
}
