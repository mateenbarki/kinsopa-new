import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { PricingCards } from '../components/marketing/PricingCards';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/Toast';
import { useAuthState } from '../lib/auth';
import { useCheckout } from '../lib/billing';
import { errorMessage } from '../lib/errors';
import { useWorkspaceState } from '../lib/workspace';

/** The landing header's "Login" pill, shared so both controls react the same way. */
const HEADER_CONTROL =
  'whitespace-nowrap rounded-full border border-line bg-white px-4 py-2 text-[15px] font-medium text-ink transition-colors hover:bg-[#E8E8E8]';

/** Step between sign-up and the app: pick a plan and pay. */
export function ChoosePlanPage() {
  const { me } = useWorkspaceState();
  const { signOut } = useAuthState();
  const navigate = useNavigate();
  const toast = useToast();
  const checkout = useCheckout();
  const [params] = useSearchParams();
  const chosen = params.get('plan');

  if (me?.subscription.active) {
    return <Navigate to={me.workspaces.length ? '/app/home' : '/onboarding'} replace />;
  }

  return (
    <div className="min-h-screen px-5 pb-16">
      <header className="mx-auto flex h-16 max-w-3xl items-center justify-between">
        {/* A brand mark here: it reacts like a control but goes nowhere. */}
        <Logo interactive />
        <div className="flex items-center gap-4 text-sm font-semibold text-ink">
          <Link to="/app/settings/billing" className={HEADER_CONTROL}>
            Settings
          </Link>
          <button type="button" onClick={() => void signOut().then(() => navigate('/'))} className={HEADER_CONTROL}>
            Sign out
          </button>
        </div>
      </header>
      <main className="pt-6 text-center">
        <h1 className="mb-8 text-3xl font-extrabold text-ink md:text-4xl">Choose your plan</h1>
        <PricingCards
          initialInterval={params.get('interval') === 'year' ? 'year' : 'month'}
          renderAction={(plan, interval) => (
            <Button
              className="w-full"
              variant={(chosen ? chosen === plan.key : plan.popular) ? 'primary' : 'secondary'}
              loading={checkout.isPending && checkout.variables?.plan === plan.key}
              disabled={checkout.isPending}
              onClick={() =>
                checkout.mutate(
                  { plan: plan.key, interval },
                  { onError: (error) => toast.error(errorMessage(error, 'Checkout couldn’t open. Please try again.')) },
                )
              }
            >
              Start 7 day free trial
            </Button>
          )}
        />
      </main>
    </div>
  );
}
