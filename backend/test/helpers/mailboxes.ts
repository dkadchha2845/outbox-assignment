import type {
  MailboxProvisioner,
  ProvisionedMailbox,
} from '../../src/modules/senders/mailbox-provisioner.js';

export interface TestProvisioner extends MailboxProvisioner {
  /** Every mailbox handed out so far, with its plaintext password. */
  issued: ProvisionedMailbox[];
  /** Makes the next call fail, as when the mail provider is unreachable. */
  failNext: () => void;
}

/**
 * Hands out distinct, well-formed mailboxes without a network call. Tests that
 * actually send mail use real Ethereal accounts instead (Task 7.1).
 */
export function testProvisioner(): TestProvisioner {
  const issued: ProvisionedMailbox[] = [];
  let failing = false;

  return {
    issued,
    failNext: () => {
      failing = true;
    },
    provision() {
      if (failing) {
        failing = false;
        return Promise.reject(new Error('connect ETIMEDOUT api.nodemailer.com:443'));
      }
      const n = issued.length + 1;
      const mailbox: ProvisionedMailbox = {
        email: `Mailbox.${n}.${Date.now().toString(36)}@ethereal.email`,
        smtpHost: 'smtp.ethereal.email',
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: `mailbox.${n}@ethereal.email`,
        smtpPass: `plaintext-smtp-password-${n}`,
      };
      issued.push(mailbox);
      return Promise.resolve(mailbox);
    },
  };
}
