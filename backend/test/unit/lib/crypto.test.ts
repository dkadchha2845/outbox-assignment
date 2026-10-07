import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretBox, DecryptionError } from '../../../src/lib/crypto.js';

const key = Buffer.alloc(32, 9);
const box = createSecretBox(key);
const CONTEXT = 'sender:0192a1b2:smtp-password';
const SECRET = 'correct horse battery staple';

describe('secret box', () => {
  it('decrypts what it encrypted', () => {
    expect(box.decrypt(box.encrypt(SECRET, CONTEXT), CONTEXT)).toBe(SECRET);
  });

  it.each([
    ['an empty string', ''],
    ['unicode', 'pässwörd ✓ 密码'],
    ['a long value', 'x'.repeat(10_000)],
    ['a Slack webhook URL', 'https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX'],
  ])('round-trips %s', (_label, value) => {
    expect(box.decrypt(box.encrypt(value, CONTEXT), CONTEXT)).toBe(value);
  });

  it('produces the documented format: v1, 12-byte nonce, 16-byte tag, ciphertext', () => {
    const [version, nonce, tag, ciphertext, ...rest] = box.encrypt(SECRET, CONTEXT).split(':');

    expect(version).toBe('v1');
    expect(Buffer.from(nonce ?? '', 'base64url')).toHaveLength(12);
    expect(Buffer.from(tag ?? '', 'base64url')).toHaveLength(16);
    expect(Buffer.from(ciphertext ?? '', 'base64url')).toHaveLength(Buffer.byteLength(SECRET));
    expect(rest).toEqual([]);
  });

  it('never contains the plaintext', () => {
    const stored = box.encrypt(SECRET, CONTEXT);

    expect(stored).not.toContain(SECRET);
    expect(Buffer.from(stored.split(':')[3] ?? '', 'base64url').toString('utf8')).not.toContain(
      'horse',
    );
  });

  it('uses a fresh nonce every time, so equal secrets do not look equal', () => {
    const stored = Array.from({ length: 200 }, () => box.encrypt(SECRET, CONTEXT));

    expect(new Set(stored).size).toBe(200);
    expect(new Set(stored.map((value) => value.split(':')[1])).size).toBe(200);
  });

  describe('refuses to decrypt', () => {
    const stored = box.encrypt(SECRET, CONTEXT);
    const parts = stored.split(':');
    /** Flips one bit of one part of the stored value. */
    const flip = (index: number): string => {
      const bytes = Buffer.from(parts[index] ?? '', 'base64url');
      bytes[0] = (bytes[0] ?? 0) ^ 1;
      return parts.map((part, i) => (i === index ? bytes.toString('base64url') : part)).join(':');
    };

    it.each([
      ['a ciphertext with one bit changed', flip(3)],
      ['an auth tag with one bit changed', flip(2)],
      ['a nonce with one bit changed', flip(1)],
      [
        'a truncated ciphertext',
        parts
          .slice(0, 3)
          .concat((parts[3] ?? '').slice(0, -4))
          .join(':'),
      ],
      ['an unknown version', ['v2', ...parts.slice(1)].join(':')],
      ['a value with a part missing', parts.slice(0, 3).join(':')],
      ['a value with an extra part', `${stored}:extra`],
      ['a value that was never ciphertext', 'unprovisioned'],
      ['plaintext stored by mistake', SECRET],
      ['an empty string', ''],
    ])('%s', (_label, tampered) => {
      expect(() => box.decrypt(tampered, CONTEXT)).toThrow(DecryptionError);
    });

    it('a ciphertext moved to another row (a different context)', () => {
      expect(() => box.decrypt(stored, 'sender:someone-else:smtp-password')).toThrow(
        DecryptionError,
      );
    });

    it('a ciphertext moved to another column of the same row', () => {
      expect(() => box.decrypt(stored, 'sender:0192a1b2:something-else')).toThrow(DecryptionError);
    });

    it('with a different key', () => {
      expect(() => createSecretBox(randomBytes(32)).decrypt(stored, CONTEXT)).toThrow(
        DecryptionError,
      );
    });
  });

  it.each([
    ['a nonce that is too short', 1, 8],
    ['a nonce that is too long', 1, 16],
    ['a tag that is too short', 2, 8],
    ['a tag that is too long', 2, 32],
  ])('refuses %s before trying to decrypt', (_label, part, bytes) => {
    const parts = box.encrypt(SECRET, CONTEXT).split(':');
    parts[part] = randomBytes(bytes).toString('base64url');

    expect(() => box.decrypt(parts.join(':'), CONTEXT)).toThrow(DecryptionError);
  });

  it('gives the same error whatever went wrong, with nothing about the cause in it', () => {
    const stored = box.encrypt(SECRET, CONTEXT);
    const messages = [
      () => box.decrypt('garbage', CONTEXT),
      () => box.decrypt(stored, 'wrong-context'),
      () => createSecretBox(randomBytes(32)).decrypt(stored, CONTEXT),
    ].map((attempt) => {
      try {
        attempt();
        return 'did not throw';
      } catch (error) {
        return String(error);
      }
    });

    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).not.toMatch(/tag|auth|key|context|nonce/i);
  });

  it('rejects a key that is not 32 bytes', () => {
    expect(() => createSecretBox(Buffer.alloc(16))).toThrow(/32 bytes/);
  });
});
