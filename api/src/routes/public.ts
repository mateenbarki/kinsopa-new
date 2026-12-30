import type { FastifyPluginAsync } from 'fastify';
import {
  PLATFORM_CAPABILITIES,
  VISIBLE_PLATFORM_KEYS,
  platformAvailability,
  yearlyPriceCents,
  type PlanDTO,
  type PlatformStatusDTO,
} from '@kinsopa/shared';
import { listPlans } from '../services/limits.js';

/**
 * Public capability information: limits, requirements and whether this
 * deployment can actually use a platform. Contains no secrets — only the names
 * of missing environment variables.
 */
export const publicRoutes: FastifyPluginAsync = async (app) => {
  app.get('/v1/platforms', async (): Promise<{ platforms: PlatformStatusDTO[] }> => {
    const platforms = VISIBLE_PLATFORM_KEYS.map((key) => {
      const availability = platformAvailability(key, process.env, {
        enabledByFlag: PLATFORM_CAPABILITIES[key].live,
      });
      return {
        ...availability,
        label: PLATFORM_CAPABILITIES[key].label,
      };
    });
    return { platforms };
  });

  app.get('/v1/platforms/:platform', async (request, reply) => {
    const { platform } = request.params as { platform: string };
    if (!(platform in PLATFORM_CAPABILITIES)) {
      return reply.code(404).send({ error: { code: 'not_found', message: 'Unknown platform.' } });
    }
    const key = platform as keyof typeof PLATFORM_CAPABILITIES;
    return {
      capabilities: PLATFORM_CAPABILITIES[key],
      availability: platformAvailability(key, process.env, {
        enabledByFlag: PLATFORM_CAPABILITIES[key].live,
      }),
    };
  });

  app.get('/v1/plans', async (): Promise<{ plans: PlanDTO[] }> => {
    const plans = await listPlans();
    return {
      plans: plans.map((plan) => ({
        key: plan.key,
        name: plan.name,
        priceMonthlyCents: plan.priceMonthlyCents,
        priceYearlyCents: yearlyPriceCents(plan.priceMonthlyCents),
        workspaceLimit: plan.workspaceLimit,
        userLimit: plan.userLimit,
        accountLimit: plan.accountLimit,
        features: plan.features,
      })),
    };
  });
};
