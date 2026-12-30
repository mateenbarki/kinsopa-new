import { Link, Outlet } from 'react-router-dom';
import { Logo } from '../Logo';
import { ButtonLink } from '../ui/Button';
import { useAuthState } from '../../lib/auth';

const FOOTER_LEGAL = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/data-deletion', label: 'Data deletion' },
];

export function MarketingLayout() {
  const { configured, isSignedIn } = useAuthState();

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="sticky top-0 z-20 border-b border-line bg-canvas/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-3">
          <Logo to="/" />
          <nav aria-label="Site" className="hidden items-center gap-6 text-[13.5px] text-muted sm:flex">
            <Link to="/pricing" className="hover:text-ink">
              Pricing
            </Link>
            <Link to="/data-deletion" className="hover:text-ink">
              Data deletion
            </Link>
          </nav>
          <div className="flex items-center gap-2">
            {isSignedIn ? (
              <ButtonLink to="/app/home" size="sm">
                Open app
              </ButtonLink>
            ) : (
              <>
                <Link
                  to="/sign-in"
                  className="rounded-control px-3 py-1.5 text-[13.5px] font-medium text-ink hover:bg-[#f1f2ee]"
                >
                  Sign in
                </Link>
                <ButtonLink to="/sign-up" size="sm">
                  {configured ? 'Get started' : 'Get started'}
                </ButtonLink>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-5 py-10 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-xs">
            <Logo />
            <p className="mt-3 text-[13px] leading-6 text-muted">
              Your content. Everywhere. One calm place to write, adapt and publish to every social
              account you manage.
            </p>
          </div>
          <div className="flex flex-wrap gap-10 text-[13px]">
            <div>
              <h2 className="mb-2 font-heading text-[12px] font-semibold uppercase tracking-wide text-ink">
                Product
              </h2>
              <ul className="space-y-1.5 text-muted">
                <li>
                  <Link to="/pricing" className="hover:text-ink">
                    Pricing
                  </Link>
                </li>
                <li>
                  <Link to="/sign-up" className="hover:text-ink">
                    Create an account
                  </Link>
                </li>
                <li>
                  <Link to="/sign-in" className="hover:text-ink">
                    Sign in
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <h2 className="mb-2 font-heading text-[12px] font-semibold uppercase tracking-wide text-ink">
                Legal
              </h2>
              <ul className="space-y-1.5 text-muted">
                {FOOTER_LEGAL.map((item) => (
                  <li key={item.to}>
                    <Link to={item.to} className="hover:text-ink">
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h2 className="mb-2 font-heading text-[12px] font-semibold uppercase tracking-wide text-ink">
                Contact
              </h2>
              <ul className="space-y-1.5 text-muted">
                <li>
                  <a href="mailto:hello@kinsopa.com" className="hover:text-ink">
                    hello@kinsopa.com
                  </a>
                </li>
                <li>
                  <a href="mailto:privacy@kinsopa.com" className="hover:text-ink">
                    privacy@kinsopa.com
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>
        <div className="border-t border-line px-5 py-4">
          <p className="mx-auto max-w-6xl text-[12px] text-muted">
            © {new Date().getFullYear()} Kinsopa. Kinsopa is a publishing bridge: your media passes
            through and is deleted — it is never kept in a library.
          </p>
        </div>
      </footer>
    </div>
  );
}
