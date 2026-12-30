import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { demoSignInEnabled } from '../env.js';

/**
 * The development demo account. It is not a Clerk user: the API signs a short
 * token of its own, and only while `demoSignInEnabled` is true (development with
 * DEMO_SIGN_IN=1). In production the token can never be created or verified.
 */
export const DEMO_CLERK_ID = 'demo-local';

const TOKEN_PREFIX = 'demo';
const TTL_MS = 12 * 60 * 60 * 1000;

/** Ephemeral: a restart signs the demo account out, and nothing is stored. */
const secret = randomBytes(32);

function sign(payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createDemoToken(): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: DEMO_CLERK_ID, exp: Date.now() + TTL_MS }),
  ).toString('base64url');
  return `${TOKEN_PREFIX}.${payload}.${sign(payload)}`;
}

export function verifyDemoToken(token: string): string | null {
  if (!demoSignInEnabled) return null;

  const [prefix, payload, signature] = token.split('.');
  if (prefix !== TOKEN_PREFIX || !payload || !signature) return null;

  const expected = sign(payload);
  if (expected.length !== signature.length) return null;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      sub?: unknown;
      exp?: unknown;
    };
    if (parsed.sub !== DEMO_CLERK_ID) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return DEMO_CLERK_ID;
  } catch {
    return null;
  }
}
