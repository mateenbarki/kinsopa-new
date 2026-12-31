import type { ReactNode } from 'react';
import { Logo } from '../../components/Logo';
import { BackHomeLink } from '../../components/layout/BackHomeLink';
import { AuthModeToggle, type AuthMode } from './AuthModeToggle';

/**
 * The frame shared by sign-in and sign-up: a white page with the way home in the
 * corner, then a centred column holding the logo, the toggle and the heading.
 * Clerk draws the form itself; its own card, heading and footer are hidden in the
 * appearance settings so they don't repeat ours.
 */
export function AuthShell({
  mode,
  title,
  subtitle,
  children,
  footer,
}: {
  mode?: AuthMode;
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-white">
      <div className="px-5 pt-6 sm:px-10 sm:pt-8">
        <BackHomeLink />
      </div>
      <main className="flex flex-1 justify-center px-5 pb-16 pt-10 sm:pt-14">
        <div className="w-full max-w-[576px]">
          <div className="flex flex-col items-center">
            <Logo to="/" size={26} />
            {mode ? <AuthModeToggle mode={mode} className="mt-6" /> : null}
            <h1 className="mt-7 text-center text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-ink sm:text-[40px]">
              {title}
            </h1>
            {subtitle ? <p className="mt-3 text-center text-[15px] leading-6 text-muted">{subtitle}</p> : null}
          </div>
          <div className="mt-9">{children}</div>
          {footer ? (
            <div className="mt-7 space-y-2.5 text-center text-[14px] leading-6 text-muted">{footer}</div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

/** Shown while sign-in cannot open. The reason is logged for admins, not shown. */
export function NotAvailableCard() {
  return (
    <div className="text-center text-[15px] leading-6 text-muted">
      <p>Accounts open soon.</p>
      <a href="mailto:hello@kinsopa.com" className="mt-2 inline-block font-semibold text-deep-pink hover:underline">
        Contact us
      </a>
    </div>
  );
}
