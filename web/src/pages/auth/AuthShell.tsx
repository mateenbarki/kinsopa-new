import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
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
        <Link to="/pricing" className="text-[13px] text-muted hover:text-ink">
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

/** Shown whenever a required integration is missing, with the real reason. */
export function NotAvailableCard({
  title,
  reason,
  configuration,
}: {
  title: string;
  reason: string;
  configuration: string[];
}) {
  return (
    <div className="rounded-card border border-line bg-surface p-6">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-[#f0dcb4] bg-[#fdf8ed] text-[#6b5320]">
          <ShieldAlert className="size-4" aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-heading text-[15px] font-semibold text-ink">{title}</h2>
          <p className="mt-1 text-[13px] leading-6 text-muted">{reason}</p>
        </div>
      </div>
      <div className="mt-4 rounded-control border border-line bg-canvas px-3.5 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          Required configuration
        </p>
        <ul className="mt-1.5 space-y-1 font-mono text-[12px] text-ink">
          {configuration.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </div>
      <p className="mt-3 text-[12px] leading-5 text-muted">
        Nothing is faked while this is missing — the app keeps working for everything that does not
        need an account.
      </p>
    </div>
  );
}
