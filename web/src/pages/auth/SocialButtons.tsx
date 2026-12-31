/** The social sign-in method enabled on the Clerk instance. */
export type SocialStrategy = 'oauth_google';

const PROVIDERS: { strategy: SocialStrategy; label: string }[] = [
  { strategy: 'oauth_google', label: 'Continue with Google' },
];

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.06 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h6.19a5.3 5.3 0 0 1-2.3 3.48v2.9h3.72c2.18-2 3.45-4.96 3.45-8.39Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.1 0 5.7-1.03 7.6-2.8l-3.72-2.9c-1.03.69-2.35 1.1-3.88 1.1-2.98 0-5.5-2.01-6.4-4.72H1.75v2.98A12 12 0 0 0 12 24Z"
      />
      <path fill="#FBBC05" d="M5.6 14.68a7.2 7.2 0 0 1 0-4.6V7.1H1.75a12 12 0 0 0 0 10.56l3.85-2.98Z" />
      <path
        fill="#EA4335"
        d="M12 4.75c1.68 0 3.2.58 4.4 1.72l3.3-3.3C17.7 1.19 15.1 0 12 0A12 12 0 0 0 1.75 7.1l3.85 2.98C6.5 6.76 9.02 4.75 12 4.75Z"
      />
    </svg>
  );
}

const MARKS: Record<SocialStrategy, () => React.JSX.Element> = {
  oauth_google: GoogleMark,
};

/** Full-width light grey buttons, one per enabled provider. */
export function SocialButtons({
  onSelect,
  disabled = false,
}: {
  onSelect: (strategy: SocialStrategy) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2.5">
      {PROVIDERS.map((provider) => {
        const Mark = MARKS[provider.strategy];
        return (
          <button
            key={provider.strategy}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(provider.strategy)}
            className="btn flex h-12 w-full items-center justify-center gap-2.5 rounded-[14px] bg-line text-[15px] font-semibold text-ink transition-colors hover:bg-[#dfe0e6] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Mark />
            {provider.label}
          </button>
        );
      })}
    </div>
  );
}

/** The thin rule with "OR" in the middle. */
export function OrDivider() {
  return (
    <div className="flex items-center gap-4">
      <span className="h-px flex-1 bg-line" />
      <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">OR</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}
