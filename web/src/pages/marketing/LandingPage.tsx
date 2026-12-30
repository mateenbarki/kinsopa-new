import { Link } from 'react-router-dom';
import { ArrowRight, Check, ImageOff, KeyRound, Layers, ShieldCheck, Timer } from 'lucide-react';
import { PLATFORM_CAPABILITIES, PLATFORM_KEYS, formatPrice, PLAN_DEFINITIONS } from '@kinsopa/shared';
import { ButtonLink } from '../../components/ui/Button';
import { useAuthState } from '../../lib/auth';

const STEPS = [
  {
    icon: Layers,
    title: 'Write once',
    body: 'One caption in the Original tab. Everything else follows it until you change something.',
  },
  {
    icon: Check,
    title: 'Adjust per platform',
    body: 'Each account gets its own tab for caption, hashtags, link and media order — with live limit checks.',
  },
  {
    icon: ArrowRight,
    title: 'Publish everywhere',
    body: 'One explicit click sends each account its own job. One failure never blocks the rest.',
  },
];

export function LandingPage() {
  const { configured } = useAuthState();

  return (
    <>
      <section className="mx-auto w-full max-w-6xl px-5 pb-16 pt-14 sm:pt-20">
        <div className="grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr]">
          <div>
            <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-[12px] font-medium text-muted">
              <span className="size-1.5 rounded-full bg-brand-green" aria-hidden="true" />
              A publishing bridge, not a media library
            </p>
            <h1 className="font-heading text-[2.6rem] leading-[1.05] font-semibold tracking-tight text-ink sm:text-[3.4rem]">
              Your content.
              <br />
              <span className="text-deep-green">Everywhere.</span>
            </h1>
            <p className="mt-5 max-w-xl text-[15px] leading-7 text-muted">
              Kinsopa is one calm workspace for the posts you publish everywhere. Connect your
              accounts, write once, adjust what each platform needs, and publish to all of them with
              a single click.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <ButtonLink to="/sign-up" size="lg" iconRight={<ArrowRight className="size-4" aria-hidden="true" />}>
                Start free
              </ButtonLink>
              <ButtonLink to="/pricing" size="lg" variant="secondary">
                See pricing
              </ButtonLink>
            </div>
            <p className="mt-4 text-[13px] text-muted">
              Free plan: 1 workspace, 3 accounts, 10 publishes a month.
              {configured ? null : ' Sign-in is not configured on this deployment yet.'}
            </p>
          </div>

          <div className="relative">
            <div className="absolute -inset-3 -z-10 rounded-[26px] opacity-25 blur-2xl brand-gradient" aria-hidden="true" />
            <div className="rounded-card border border-line bg-surface p-5">
              <div className="flex items-center justify-between border-b border-line pb-3">
                <span className="font-heading text-[13px] font-semibold text-ink">One post</span>
                <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] text-muted">
                  Original + 4 versions
                </span>
              </div>
              <div className="mt-3 space-y-2.5">
                {PLATFORM_KEYS.slice(0, 5).map((key) => {
                  const caps = PLATFORM_CAPABILITIES[key];
                  return (
                    <div key={key} className="flex items-center gap-3 rounded-control border border-line px-3 py-2.5">
                      <span className="flex size-7 items-center justify-center rounded-[7px] bg-canvas font-heading text-[12px] font-semibold text-ink">
                        {caps.label.slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-ink">{caps.label}</p>
                        <p className="truncate text-[11.5px] text-muted">{caps.accountRequirement}</p>
                      </div>
                      <span className="shrink-0 rounded-full border border-line bg-canvas px-2 py-0.5 text-[11px] font-medium text-muted">
                        Version
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-[11.5px] leading-5 text-muted">
                Each row is its own job with its own status. A platform without credentials says
                “Not available yet” and explains why — nothing is faked.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="border-y border-line bg-surface">
        <div className="mx-auto grid w-full max-w-6xl gap-8 px-5 py-12 sm:grid-cols-3">
          {STEPS.map((step) => (
            <div key={step.title}>
              <span className="mb-3 flex size-9 items-center justify-center rounded-control border border-line bg-canvas text-deep-green">
                <step.icon className="size-4" aria-hidden="true" />
              </span>
              <h2 className="font-heading text-[15px] font-semibold text-ink">{step.title}</h2>
              <p className="mt-1.5 text-[13.5px] leading-6 text-muted">{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-5 py-14">
        <h2 className="font-heading text-2xl font-semibold text-ink">Built for the way you publish</h2>
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <Feature
            icon={ImageOff}
            title="No media library"
            body="Files pass through our server to the platforms, then they are deleted. Nothing is kept, nothing is searchable, nothing leaks."
          />
          <Feature
            icon={KeyRound}
            title="Official OAuth only"
            body="We never ask for a social password. Tokens are encrypted with AES-256-GCM and never reach the browser or a log."
          />
          <Feature
            icon={Timer}
            title="Two-hour hard expiry"
            body="Temporary uploads are removed the moment every target finishes — or after two hours, whichever comes first."
          />
          <Feature
            icon={ShieldCheck}
            title="Workspace isolation"
            body="Every query is scoped to a workspace and checked on the server. Roles: Owner, Admin, Editor, Viewer."
          />
        </div>
      </section>

      <section className="border-t border-line bg-surface">
        <div className="mx-auto w-full max-w-6xl px-5 py-14">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="font-heading text-2xl font-semibold text-ink">Simple plans</h2>
              <p className="mt-1.5 text-sm text-muted">
                One publish is one post, however many accounts receive it. Yearly costs 10 months.
              </p>
            </div>
            <Link to="/pricing" className="text-[13.5px] font-medium text-deep-green hover:underline">
              Compare plans →
            </Link>
          </div>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PLAN_DEFINITIONS.map((plan) => (
              <div key={plan.key} className="rounded-card border border-line bg-canvas p-5">
                <p className="font-heading text-[13px] font-semibold uppercase tracking-wide text-muted">
                  {plan.name}
                </p>
                <p className="mt-2 font-heading text-2xl font-semibold text-ink">
                  {formatPrice(plan.priceMonthlyCents)}
                  <span className="ml-1 text-[12px] font-normal text-muted">/ month</span>
                </p>
                <ul className="mt-3 space-y-1.5 text-[13px] text-muted">
                  {plan.features.slice(0, 3).map((feature) => (
                    <li key={feature} className="flex items-start gap-1.5">
                      <Check className="mt-0.5 size-3.5 shrink-0 text-brand-green" aria-hidden="true" />
                      {feature}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-5 py-16">
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          <div className="grid items-center gap-6 p-8 sm:grid-cols-[1fr_auto]">
            <div>
              <h2 className="font-heading text-xl font-semibold text-ink">
                Publish less awkwardly this week.
              </h2>
              <p className="mt-1.5 max-w-xl text-sm text-muted">
                Start on the free plan. Connect three accounts and publish ten posts a month — no card
                required.
              </p>
            </div>
            <ButtonLink to="/sign-up" size="lg">
              Create your workspace
            </ButtonLink>
          </div>
          <div className="gradient-thread h-[3px]" aria-hidden="true" />
        </div>
      </section>
    </>
  );
}

function Feature({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof Check;
  title: string;
  body: string;
}) {
  return (
    <div>
      <Icon className="size-4 text-deep-pink" aria-hidden="true" />
      <h3 className="mt-2 font-heading text-[14px] font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-[13px] leading-6 text-muted">{body}</p>
    </div>
  );
}
