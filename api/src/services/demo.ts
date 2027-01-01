import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memberships, posts, socialAccounts, users, workspaces } from '../db/schema.js';
import { DEMO_CLERK_ID } from '../auth/demo.js';

const DEMO_SLUG = 'demo-workspace';
const DEMO_EMAIL = 'demo@kinsopa.test';

/**
 * The accounts the demo workspace shows in the composer. They exist so the UI can
 * be driven end to end; none of them can publish, because there is no credential.
 */
const DEMO_CONNECTIONS = [
  { platform: 'facebook' as const, displayName: 'Demo Page' },
  { platform: 'instagram' as const, displayName: 'demo.studio' },
  { platform: 'tiktok' as const, displayName: 'demostudio' },
];

const DEMO_DRAFTS = [
  'Our new collection is live. Here is the first look, plus what changed and why.',
  'Behind the scenes this week: what we are making next.',
];

/**
 * The test account behind "Demo sign in (dev only)": one workspace with a few
 * drafts and complimentary access, so nothing ever reaches a payment provider.
 * It has no connected accounts, so it cannot publish anywhere. Idempotent: each
 * sign-in reuses the same rows.
 */
export async function ensureDemoAccount(): Promise<void> {
  await db
    .insert(users)
    .values({
      clerkId: DEMO_CLERK_ID,
      email: DEMO_EMAIL,
      name: 'Demo account',
      complimentaryAccess: true,
    })
    .onConflictDoUpdate({
      target: users.clerkId,
      set: { deletedAt: null, updatedAt: new Date() },
    });

  const [user] = await db.select().from(users).where(eq(users.clerkId, DEMO_CLERK_ID)).limit(1);
  if (!user) throw new Error('Failed to create the demo user.');

  const existing = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.slug, DEMO_SLUG))
    .limit(1);

  const workspace =
    existing[0] ??
    (
      await db
        .insert(workspaces)
        .values({ name: 'Demo workspace', slug: DEMO_SLUG, ownerUserId: user.id })
        .returning()
    )[0];
  if (!workspace) throw new Error('Failed to create the demo workspace.');

  await db
    .insert(memberships)
    .values({ workspaceId: workspace.id, userId: user.id, role: 'owner' })
    .onConflictDoNothing();

  const [draft] = await db
    .select({ id: posts.id })
    .from(posts)
    .where(eq(posts.workspaceId, workspace.id))
    .limit(1);

  if (!draft) {
    await db.insert(posts).values(
      DEMO_DRAFTS.map((body) => ({
        workspaceId: workspace.id,
        authorUserId: user.id,
        body,
        status: 'draft' as const,
      })),
    );
  }

  // Sample connections so the composer, uploads and scheduling can be exercised
  // without real provider credentials. They carry no credential row at all, so
  // publishing to one fails with "reconnect this account" — never a fake success.
  for (const sample of DEMO_CONNECTIONS) {
    await db
      .insert(socialAccounts)
      .values({
        workspaceId: workspace.id,
        platform: sample.platform,
        externalId: `demo-${sample.platform}`,
        displayName: sample.displayName,
        status: 'connected',
        metadata: { demo: true },
      })
      .onConflictDoNothing();
  }
}
