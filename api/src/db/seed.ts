import { PLAN_DEFINITIONS } from '@kinsopa/shared';
import { closeDatabase, db } from './client.js';
import { plans } from './schema.js';

/**
 * Plans are database records so limits can be enforced server-side without a
 * deploy. The numbers come from @kinsopa/shared, which the UI also reads.
 */
export async function seedPlans(): Promise<void> {
  for (const plan of PLAN_DEFINITIONS) {
    await db
      .insert(plans)
      .values({
        key: plan.key,
        name: plan.name,
        priceMonthlyCents: plan.priceMonthlyCents,
        workspaceLimit: plan.workspaceLimit,
        userLimit: plan.userLimit,
        accountLimit: plan.accountLimit,
        publishesPerMonth: plan.publishesPerMonth,
        features: plan.features,
        sort: plan.sort,
      })
      .onConflictDoUpdate({
        target: plans.key,
        set: {
          name: plan.name,
          priceMonthlyCents: plan.priceMonthlyCents,
          workspaceLimit: plan.workspaceLimit,
          userLimit: plan.userLimit,
          accountLimit: plan.accountLimit,
          publishesPerMonth: plan.publishesPerMonth,
          features: plan.features,
          sort: plan.sort,
        },
      });
  }
}

const isDirectRun = process.argv[1] && /seed\.(ts|js)$/.test(process.argv[1]);

if (isDirectRun) {
  try {
    await seedPlans();
    console.log(`[db] seeded ${PLAN_DEFINITIONS.length} plans`);
  } catch (error) {
    console.error('[db] seed failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
