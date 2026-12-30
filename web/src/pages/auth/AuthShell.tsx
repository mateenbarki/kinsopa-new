import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../../components/Logo';

export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-4">
        <Logo to="/" />
        <Link to="/pricing" className="text-[13px] text-muted hover:text-deep-pink">
          Pricing
        </Link>
      </header>
      <main className="flex flex-1 items-start justify-center px-5 pb-16 pt-6 sm:items-center sm:pt-0">
        <div className="w-full max-w-[420px]">
          <div className="mb-6 text-center">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-ink">{title}</h1>
            <p className="mt-1.5 text-[13.5px] text-muted">{subtitle}</p>
          </div>
          {children}
          {footer ? <div className="mt-6 text-center text-[13px] text-muted">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}

/** Shown while sign-in cannot open. The reason is logged for admins, not shown. */
export function NotAvailableCard() {
  return (
    <div className="rounded-card border border-line p-6 text-center text-sm text-muted">
      <p>Accounts open soon.</p>
      <a href="mailto:hello@kinsopa.com" className="mt-4 inline-block font-semibold text-deep-pink underline">
        Contact us
      </a>
    </div>
  );
}
