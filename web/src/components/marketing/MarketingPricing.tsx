import { PricingCards } from './PricingCards';
import { ButtonLink } from '../ui/Button';
import { useAuthState } from '../../lib/auth';
import { choosePlanPath, signUpPath } from '../../lib/planLinks';

/** Public pricing: the choice is carried through sign-up to checkout. */
export function MarketingPricing() {
  const { isSignedIn } = useAuthState();
  return (
    <PricingCards
      renderAction={(plan, interval) => {
        const chosen = choosePlanPath(plan.key, interval);
        return (
          <ButtonLink
            to={isSignedIn ? chosen : signUpPath(chosen)}
            variant={plan.popular ? 'primary' : 'secondary'}
            className="w-full"
          >
            Choose {plan.name}
          </ButtonLink>
        );
      }}
    />
  );
}
