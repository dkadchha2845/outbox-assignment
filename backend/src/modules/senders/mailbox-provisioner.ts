/** A mailbox that mail can be sent through. */
export interface ProvisionedMailbox {
  email: string;
  smtpHost: string;
  smtpPort: number;
  /** True for implicit TLS (port 465); false for STARTTLS. */
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
}

/**
 * Obtains a real mailbox for a new sender. The production implementation
 * creates an Ethereal account (Task 7.1). Keeping it behind an interface means
 * the sender logic does not depend on a network call, and tests can supply
 * mailboxes of their own.
 */
export interface MailboxProvisioner {
  provision(): Promise<ProvisionedMailbox>;
}
