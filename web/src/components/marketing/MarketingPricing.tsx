import { PricingCards } from './PricingCards';
import { MarketingButtonLink } from './MarketingButton';
import { useAuthState } from '../../lib/auth';
import { choosePlanPath, signUpPath } from '../../lib/planLinks';

/** Public pricing: the choice is carried through sign-up to checkout. */
export function MarketingPricing() {
  const { isSignedIn } = useAuthState();
  return (
    <PricingCards
      tone="marketing"
      renderAction={(plan, interval) => {
        const chosen = choosePlanPath(plan.key, interval);
        return (
          <MarketingButtonLink
            to={isSignedIn ? chosen : signUpPath(chosen)}
            variant={plan.popular ? 'primary' : 'secondary'}
            arrow={plan.popular}
            className="w-full"
          >
            Choose {plan.name}
          </MarketingButtonLink>
        );
      }}
    />
  );
}
