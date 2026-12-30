import { eq, isNull, and } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users, type UserRow } from '../db/schema.js';
import { fetchClerkProfile } from '../auth/clerk.js';

/**
 * Creates the local user row on first authenticated request, and refreshes the
 * Clerk-sourced profile fields when they changed. Webhooks also create the row,
 * so either path is enough on its own.
 */
export async function ensureUser(clerkUserId: string): Promise<UserRow> {
  const existing = await db
    .select()
    .from(users)
    .where(and(eq(users.clerkId, clerkUserId), isNull(users.deletedAt)))
    .limit(1);

  const found = existing[0];
  if (found) return found;

  const profile = await fetchClerkProfile(clerkUserId);

  await db
    .insert(users)
    .values({
      clerkId: clerkUserId,
      email: profile.email,
      name: profile.name,
      imageUrl: profile.imageUrl,
    })
    .onConflictDoNothing({ target: users.clerkId });

  const created = await db.select().from(users).where(eq(users.clerkId, clerkUserId)).limit(1);
  const row = created[0];
  if (!row) throw new Error('Failed to create the user row.');
  return row;
}

/** Webhook path: upsert from a verified Clerk payload. */
export async function upsertUserFromClerk(input: {
  clerkId: string;
  email: string;
  name: string | null;
  imageUrl: string | null;
}): Promise<void> {
  await db
    .insert(users)
    .values({
      clerkId: input.clerkId,
      email: input.email,
      name: input.name,
      imageUrl: input.imageUrl,
    })
    .onConflictDoUpdate({
      target: users.clerkId,
      set: {
        email: input.email,
        name: input.name,
        imageUrl: input.imageUrl,
        updatedAt: new Date(),
        deletedAt: null,
      },
    });
}

export async function findUserByClerkId(clerkId: string): Promise<UserRow | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(and(eq(users.clerkId, clerkId), isNull(users.deletedAt)))
    .limit(1);
  return rows[0];
}

export async function markUserDeleted(clerkId: string): Promise<void> {
  await db
    .update(users)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(users.clerkId, clerkId));
}
