import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption for secrets that must be stored and later used again: SMTP
 * passwords and Slack credentials. (Secrets that only need to be checked, such
 * as passwords, would be hashed instead; there are none of those here.)
 *
 * AES-256-GCM: confidentiality plus integrity. A ciphertext that has been
 * altered, truncated, or moved does not decrypt to garbage; it fails.
 *
 * Stored format, four dot-free parts joined by ':':
 *
 *   v1 : <nonce, 12 bytes> : <auth tag, 16 bytes> : <ciphertext>     (base64url)
 *
 * `v1` names the key and scheme, so the key can be rotated later: new values
 * are written as v2 while v1 values stay readable until re-encrypted.
 */

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Thrown for anything that does not decrypt: wrong key, wrong context, altered
 * data, or a value that was never ciphertext. Deliberately says nothing about
 * which, so it cannot help someone probing stored values.
 */
export class DecryptionError extends Error {
  constructor() {
    super('The stored secret could not be decrypted.');
    this.name = 'DecryptionError';
  }
}

export interface SecretBox {
  /**
   * @param context What this secret is and which row it belongs to, for example
   *   `sender:<id>:smtp-password`. It is bound into the ciphertext (as GCM
   *   additional authenticated data) without being stored in it, so a
   *   ciphertext copied into another row or column will not decrypt there.
   */
  encrypt(plaintext: string, context: string): string;
  decrypt(stored: string, context: string): string;
}

export function createSecretBox(key: Buffer): SecretBox {
  if (key.length !== KEY_BYTES) {
    throw new Error(`The encryption key must be ${KEY_BYTES} bytes.`);
  }

  return {
    encrypt(plaintext, context) {
      // A fresh random nonce per value. Reusing a nonce with the same key
      // breaks GCM, so it is never derived or counted, only drawn at random.
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

      return [VERSION, nonce, cipher.getAuthTag(), ciphertext]
        .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
        .join(':');
    },

    decrypt(stored, context) {
      const [version, nonceText, tagText, ciphertextText, ...extra] = stored.split(':');
      if (
        version !== VERSION ||
        nonceText === undefined ||
        tagText === undefined ||
        ciphertextText === undefined ||
        extra.length > 0
      ) {
        throw new DecryptionError();
      }

      const nonce = Buffer.from(nonceText, 'base64url');
      const tag = Buffer.from(tagText, 'base64url');
      if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) throw new DecryptionError();

      try {
        const decipher = createDecipheriv(ALGORITHM, key, nonce);
        decipher.setAAD(Buffer.from(context, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([
          decipher.update(Buffer.from(ciphertextText, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw new DecryptionError();
      }
    },
  };
}
