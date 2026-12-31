import { Link } from 'react-router-dom';

export type AuthMode = 'sign-in' | 'sign-up';

const OPTIONS = [
  { mode: 'sign-in', to: '/sign-in', label: 'Sign In' },
  { mode: 'sign-up', to: '/sign-up', label: 'Sign Up' },
] as const;

/** The segmented switch between the two auth pages; the active side is filled. */
export function AuthModeToggle({ mode, className = '' }: { mode: AuthMode; className?: string }) {
  return (
    <nav
      aria-label="Sign in or sign up"
      className={`inline-flex items-center gap-1 rounded-full bg-soft p-1 ${className}`}
    >
      {OPTIONS.map((option) => {
        const active = option.mode === mode;
        return (
          <Link
            key={option.mode}
            to={option.to}
            aria-current={active ? 'page' : undefined}
            className={`rounded-full px-4 py-1.5 text-[13.5px] font-semibold transition-colors ${
              active ? 'bg-rose text-white' : 'text-muted hover:text-ink'
            }`}
          >
            {option.label}
          </Link>
        );
      })}
    </nav>
  );
}
