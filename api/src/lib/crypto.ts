import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
  createHmac,
} from 'node:crypto';
import { env, tokenEncryptionConfigured } from '../env.js';

const ALGORITHM = 'aes-256-gcm';

export interface SealedValue {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

function loadKey(): Buffer {
  if (!tokenEncryptionConfigured) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY is not set. Social tokens cannot be stored or read without it.',
    );
  }
  const raw = env.TOKEN_ENCRYPTION_KEY as string;
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');

  if (key.length !== 32) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be 32 bytes, encoded as 64 hex characters or base64.',
    );
  }
  return key;
}

/** AES-256-GCM. A fresh random IV per value; the tag is stored beside it. */
export function seal(plaintext: string): SealedValue {
  const key = loadKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion: env.TOKEN_ENCRYPTION_KEY_VERSION,
  };
}

export function open(sealed: SealedValue): string {
  const key = loadKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

/** Opaque, unguessable tokens for invitations and OAuth state. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Used for signed, expiring media URLs in the relay (phase 2). */
export function signPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}
