import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { Logo } from '../Logo';
import { ButtonLink } from '../ui/Button';
import { useAuthState } from '../../lib/auth';
import { signUpPath } from '../../lib/planLinks';

const NAV = [
  { to: '/#how-it-works', label: 'How it works' },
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
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [location]);

  const links = NAV.map((item) => (
    <Link key={item.to} to={item.to} className="py-2 hover:text-ink">
      {item.label}
    </Link>
  ));

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-5">
          <Logo to="/" />
          <nav aria-label="Site" className="hidden gap-7 text-sm font-medium text-muted md:flex">
            {links}
          </nav>
          <div className="flex items-center gap-1 sm:gap-2">
            {isSignedIn ? (
              <ButtonLink to="/app/home" size="sm">
                Open app
              </ButtonLink>
            ) : (
              <>
                <Link to="/sign-in" className="whitespace-nowrap px-2 py-1.5 text-sm font-semibold text-ink">
                  Sign in
                </Link>
                <ButtonLink to={signUpPath()} size="sm" className="whitespace-nowrap">
                  Get started
                </ButtonLink>
              </>
            )}
            <button
              type="button"
              className="rounded-control p-1.5 text-ink md:hidden"
              aria-label="Menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
            </button>
          </div>
        </div>
        {menuOpen ? (
          <nav aria-label="Site" className="flex flex-col border-t border-line px-5 py-2 text-sm font-medium text-muted md:hidden">
            {links}
          </nav>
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
              <Link key={item.to} to={item.to} className="hover:text-ink">
                {item.label}
              </Link>
            ))}
            <a href="mailto:hello@kinsopa.com" className="hover:text-ink">
              Contact
            </a>
          </nav>
          <p>© {new Date().getFullYear()} Kinsopa</p>
        </div>
      </footer>
    </div>
  );
}
