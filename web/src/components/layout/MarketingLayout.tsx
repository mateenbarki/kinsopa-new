import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { Logo } from '../Logo';
import { ButtonLink } from '../ui/Button';
import { useAuthState } from '../../lib/auth';
import { signUpPath } from '../../lib/planLinks';
import { PRODUCT_ITEMS, ProductMenu } from './ProductMenu';

const NAV = [
  { to: '/pricing', label: 'Pricing' },
  { to: '/#faq', label: 'FAQ' },
];

const FOOTER = [
  { to: '/privacy', label: 'Privacy' },
  { to: '/terms', label: 'Terms' },
  { to: '/data-deletion', label: 'Data deletion' },
];

export function MarketingLayout() {
  const { isSignedIn } = useAuthState();
  const { pathname, hash } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname, hash]);

  const isActive = (to: string) =>
    to.startsWith('/#') ? pathname === '/' && hash === to.slice(1) : pathname === to;

  const pill = (to: string, label: string) => (
    <Link
      key={to}
      to={to}
      aria-current={isActive(to) ? 'page' : undefined}
      className={`rounded-control px-3 py-2 text-sm font-medium transition-colors ${
        isActive(to) ? 'bg-accent-soft text-deep-pink' : 'text-muted hover:bg-soft hover:text-ink'
      }`}
    >
      {label}
    </Link>
  );

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-5">
          <Logo to="/" />
          <nav aria-label="Site" className="hidden items-center gap-1 md:flex">
            <ProductMenu active={PRODUCT_ITEMS.some((item) => isActive(item.to))} />
            {NAV.map((item) => pill(item.to, item.label))}
          </nav>
          <div className="flex items-center gap-1 sm:gap-2">
            {isSignedIn ? (
              <ButtonLink to="/app/home" size="sm">
                Open app
              </ButtonLink>
            ) : (
              <>
                <Link to="/sign-in" className="whitespace-nowrap rounded-control px-3 py-2 text-sm font-semibold text-ink hover:bg-soft">
                  Sign in
                </Link>
                <ButtonLink to={signUpPath()} size="sm" className="whitespace-nowrap">
                  Get started
                </ButtonLink>
              </>
            )}
            <button
              type="button"
              className="rounded-control p-2 text-ink hover:bg-soft md:hidden"
              aria-label="Menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {menuOpen ? (
          <div className="absolute inset-x-0 top-full px-4 pb-4 md:hidden">
            <nav
              aria-label="Site"
              className="rounded-card border border-line bg-surface p-3 shadow-[0_26px_60px_-24px_rgba(16,19,18,0.3)]"
            >
              <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Product
              </p>
              {PRODUCT_ITEMS.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMenuOpen(false)}
                  className="block rounded-row px-3 py-2.5 hover:bg-soft"
                >
                  <span className="block text-[13.5px] font-semibold text-ink">{item.title}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-5 text-muted">{item.description}</span>
                </Link>
              ))}
              <div className="my-2 border-t border-line" />
              {NAV.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMenuOpen(false)}
                  className={`block rounded-row px-3 py-2.5 text-[13.5px] font-semibold ${
                    isActive(item.to) ? 'bg-accent-soft text-deep-pink' : 'text-ink hover:bg-soft'
                  }`}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
        ) : null}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-5 px-5 py-8 text-sm text-muted sm:flex-row">
          <Logo />
          <nav aria-label="Footer" className="flex flex-wrap justify-center gap-x-6 gap-y-2">
            {FOOTER.map((item) => (
              <Link key={item.to} to={item.to} className="hover:text-deep-pink">
                {item.label}
              </Link>
            ))}
            <a href="mailto:hello@kinsopa.com" className="hover:text-deep-pink">
              Contact
            </a>
          </nav>
          <p>© {new Date().getFullYear()} Kinsopa</p>
        </div>
      </footer>
    </div>
  );
}
