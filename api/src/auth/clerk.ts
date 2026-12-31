import { createClerkClient, verifyToken } from '@clerk/backend';
import { allowedOrigins, authConfigured, env } from '../env.js';
import { ApiError, unavailable } from '../lib/errors.js';

const clerk = authConfigured ? createClerkClient({ secretKey: env.CLERK_SECRET_KEY }) : null;

export interface ClerkProfile {
  email: string;
  name: string | null;
  imageUrl: string | null;
}

/**
 * Verifies a Clerk session token. Networkless when CLERK_JWT_KEY is set,
 * otherwise Clerk's JWKS is fetched and cached by the SDK.
 */
export async function verifySessionToken(token: string): Promise<string | null> {
  if (!clerk) return null;
  try {
    const payload = await verifyToken(token, {
      secretKey: env.CLERK_SECRET_KEY,
      ...(env.CLERK_JWT_KEY ? { jwtKey: env.CLERK_JWT_KEY } : {}),
      ...(allowedOrigins.length > 0 ? { authorizedParties: allowedOrigins } : {}),
    });
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch (error) {
    // An invalid or expired token is simply not signed in. Never log the token,
    // but do log why it was rejected: an origin missing from WEB_ORIGIN shows up
    // here as an authorized-party mismatch and is otherwise invisible.
    const reason = error instanceof Error ? error.message.slice(0, 200) : 'unknown';
    console.warn(`[auth] session token rejected: ${reason}`);
    return null;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (!value || scheme?.toLowerCase() !== 'bearer') return null;
  return value.trim() || null;
}

/** Only used the first time we see a Clerk user, to fill in email and name. */
export async function fetchClerkProfile(clerkUserId: string): Promise<ClerkProfile> {
  if (!clerk) {
    console.error('[auth] CLERK_SECRET_KEY is missing');
    throw unavailable('Sign-in is unavailable right now. Please try again soon.');
  }
  try {
    const user = await clerk.users.getUser(clerkUserId);
    const primary =
      user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId) ??
      user.emailAddresses[0];

    return {
      email: primary?.emailAddress ?? `${clerkUserId}@users.noreply.clerk.dev`,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || null,
      imageUrl: user.imageUrl || null,
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unavailable('We couldn’t load your profile. Please try again in a moment.');
  }
}

/** Account deletion starts here so a deleted user cannot sign back in. */
export async function deleteClerkUser(clerkUserId: string): Promise<void> {
  if (!clerk) return;
  await clerk.users.deleteUser(clerkUserId);
}

export const isAuthConfigured = authConfigured;
