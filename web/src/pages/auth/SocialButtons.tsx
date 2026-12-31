/** The two social sign-in methods enabled on the Clerk instance. */
export type SocialStrategy = 'oauth_google' | 'oauth_apple';

const PROVIDERS: { strategy: SocialStrategy; label: string }[] = [
  { strategy: 'oauth_google', label: 'Continue with Google' },
  { strategy: 'oauth_apple', label: 'Continue with Apple' },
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

function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <path d="M16.36 12.78c.02 2.5 2.2 3.33 2.22 3.34-.02.06-.35 1.2-1.15 2.37-.69 1.02-1.41 2.03-2.55 2.05-1.11.02-1.47-.66-2.74-.66-1.27 0-1.67.64-2.72.68-1.1.04-1.93-1.1-2.63-2.11-1.44-2.08-2.54-5.88-1.06-8.45.73-1.28 2.05-2.09 3.48-2.11 1.08-.02 2.09.72 2.75.72.65 0 1.88-.89 3.17-.76.54.02 2.06.22 3.03 1.64-.08.05-1.81 1.06-1.8 3.29M14.4 4.9c.58-.7.97-1.67.86-2.64-.84.03-1.85.56-2.45 1.26-.54.62-1 1.61-.88 2.56.93.07 1.89-.47 2.47-1.18" />
    </svg>
  );
}

const MARKS: Record<SocialStrategy, () => React.JSX.Element> = {
  oauth_google: GoogleMark,
  oauth_apple: AppleMark,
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
