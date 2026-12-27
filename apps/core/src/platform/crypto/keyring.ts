import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/** What a derived key is for. A value made for one purpose is never accepted for another. */
type Purpose = 'totp-secret' | 'cookie' | 'email-link' | 'invitation' | 'refresh-token' | 'recovery-code';

export interface SecretKey {
  id: string;
  secret: Buffer;
}

/**
 * Encryption and message authentication from one list of secrets. The first makes new values and all of them
 * read old ones, so a key is rotated by adding a new one in front.
 */
export class Keyring {
  constructor(private readonly keys: readonly [SecretKey, ...SecretKey[]]) {}

  /** The context, such as the owner's ID, must match when decrypting: values cannot be moved between rows. */
  encrypt(purpose: Purpose, plaintext: Buffer, context: string): { keyId: string; ciphertext: Buffer } {
    const [key] = this.keys;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derive(key, purpose), iv).setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { keyId: key.id, ciphertext: Buffer.concat([iv, cipher.getAuthTag(), body]) };
  }

  decrypt(purpose: Purpose, keyId: string, ciphertext: Buffer, context: string): Buffer {
    const key = this.keys.find((candidate) => candidate.id === keyId);
    if (!key) throw new Error(`Unknown encryption key ${keyId}`);
    const decipher = createDecipheriv('aes-256-gcm', derive(key, purpose), ciphertext.subarray(0, 12), {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(context)).setAuthTag(ciphertext.subarray(12, 28));
    return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]);
  }

  /** The keyed hash of a message under every key, newest first. Use the first when creating a value. */
  macs(purpose: Purpose, message: string): [Buffer, ...Buffer[]] {
    const mac = (key: SecretKey) => createHmac('sha256', derive(key, purpose)).update(message).digest();
    const [first, ...rest] = this.keys;
    return [mac(first), ...rest.map(mac)];
  }

  /**
   * The token for an emailed link, computed from the ID of its row. Only the hash is stored, so neither the
   * database, the outbox nor the queue ever holds a working link, and the worker can still write one.
   */
  linkToken(purpose: Purpose, id: string): { token: string; hash: Buffer } {
    const token = this.macs(purpose, id)[0].toString('base64url');
    return { token, hash: sha256(token) };
  }

  /** Computes the token again when the email is written, also if the key was rotated since. */
  findLinkToken(purpose: Purpose, id: string, hash: Buffer): string {
    const tokens = this.macs(purpose, id).map((mac) => mac.toString('base64url'));
    const token = tokens.find((candidate) => sha256(candidate).equals(hash));
    // This process has other keys than the one that made the link. Failing gets noticed and retried.
    if (!token) throw new Error(`No key matches the link ${id}: compare APP_SECRET_KEYS`);
    return token;
  }

  /** Packs a short-lived value for a cookie, so that its holder can neither read nor change it. */
  seal(value: object, kind: string, seconds: number): string {
    const body = Buffer.from(JSON.stringify({ value, expires: Date.now() + seconds * 1000 }));
    const { keyId, ciphertext } = this.encrypt('cookie', body, kind);
    return `${keyId}.${ciphertext.toString('base64url')}`;
  }

  unseal(sealed: string, kind: string): unknown {
    const [keyId = '', body = ''] = sealed.split('.');
    try {
      const { value, expires } = JSON.parse(
        this.decrypt('cookie', keyId, Buffer.from(body, 'base64url'), kind).toString(),
      ) as { value: unknown; expires: number };
      return expires > Date.now() ? value : null;
    } catch {
      return null;
    }
  }
}

function derive(key: SecretKey, purpose: Purpose): Buffer {
  return Buffer.from(hkdfSync('sha256', key.secret, '', purpose, 32));
}

/** For random tokens only. They have too many possibilities to guess, so a slow hash would add nothing. */
export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();
export const randomToken = (): string => randomBytes(32).toString('base64url');
