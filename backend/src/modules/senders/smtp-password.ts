import type { SecretBox } from '../../lib/crypto.js';

/** The `context` a sender's SMTP password is encrypted under. */
export const smtpPasswordContext = (senderId: string): string => `sender:${senderId}:smtp-password`;

/**
 * Returns a function that decrypts a sender's stored SMTP password. Throws a
 * `DecryptionError` for a value that was not encrypted for that sender with
 * this key, which includes a sender that was never given a mailbox.
 */
export function smtpPasswordReader(
  secrets: SecretBox,
): (sender: { id: string; smtpPassEncrypted: string }) => string {
  return (sender) => secrets.decrypt(sender.smtpPassEncrypted, smtpPasswordContext(sender.id));
}
