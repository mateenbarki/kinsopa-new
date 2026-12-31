import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { Logo } from '../Logo';
import { useAuthState } from '../../lib/auth';
import { PRODUCT_ITEMS, ProductMenu } from './ProductMenu';

/** The landing-page sections the header highlights while they are on screen. */
const SECTION_IDS = ['cross-posting', 'scheduling', 'platforms', 'faq'];

/**
 * FAQ is the section on the landing page, reached through router state so the
 * address stays "/" instead of ending in a hash.
 */
const NAV = [
  { to: '/pricing', label: 'Pricing' },
  { to: '/', section: 'faq', label: 'FAQ' },
];

const FOOTER_LINKS = [
  { to: '/pricing', label: 'Pricing' },
  { to: '/', section: 'faq', label: 'FAQ' },
  { to: '/terms', label: 'Terms' },
  { to: '/privacy', label: 'Privacy' },
  { to: '/data-deletion', label: 'Data deletion' },
];

export function MarketingLayout() {
  const { isSignedIn, user } = useAuthState();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  useEffect(() => setMenuOpen(false), [pathname]);

  // The highlighted nav item follows what is actually on screen, so it clears
  // again as soon as the reader scrolls away from that section.
  useEffect(() => {
    if (pathname !== '/') {
      setActiveSection(null);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const visible = SECTION_IDS.find((id) => {
        const element = document.getElementById(id);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        return rect.top <= window.innerHeight * 0.45 && rect.bottom > 96;
      });
      setActiveSection(visible ?? null);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [pathname]);

  const displayName = user?.name?.trim() || user?.email?.split('@')[0] || 'Account';
  const firstName = displayName.split(/\s+/)[0] || displayName;

  const isActive = (to: string, section?: string) =>
    pathname === to && (section ? activeSection === section : true);

  const pill = (item: { to: string; label: string; section?: string }) => (
    <Link
      key={item.label}
      to={item.to}
      state={item.section ? { scrollTo: item.section } : undefined}
      aria-current={isActive(item.to, item.section) ? 'page' : undefined}
      className={`rounded-full px-3.5 py-2 text-[15px] font-medium transition-colors ${
        isActive(item.to, item.section)
          ? 'bg-accent-soft text-rose'
          : 'text-muted hover:bg-soft hover:text-ink'
      }`}
    >
      {item.label}
    </Link>
  );

  return (
    <div className="marketing-theme flex min-h-screen flex-col bg-white">
      <header className="sticky top-0 z-30 border-b border-line bg-white">
        <div className="mx-auto flex h-[72px] w-full max-w-[1200px] items-center justify-between gap-4 px-5 sm:px-6">
          <Logo to="/" size={30} />
          <nav aria-label="Site" className="hidden items-center gap-1 md:flex">
            <ProductMenu active={PRODUCT_ITEMS.some((item) => item.section === activeSection)} />
            {NAV.map((item) => pill(item))}
          </nav>
          <div className="flex items-center gap-2">
            {isSignedIn ? (
              <Link
                to="/app/home"
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-line bg-white py-1 pl-1 pr-3.5 transition-colors hover:bg-soft"
              >
                {user?.imageUrl ? (
                  <img src={user.imageUrl} alt="" className="size-7 rounded-full object-cover" />
                ) : (
                  <span
                    aria-hidden="true"
                    className="grid size-7 place-items-center rounded-full bg-rose text-[12px] font-bold text-white"
                  >
                    {firstName.charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-ink">
                  {firstName}
                </span>
              </Link>
            ) : (
              <Link
                to="/sign-in"
                className="whitespace-nowrap rounded-full border border-line bg-white px-4 py-2 text-[15px] font-medium text-ink transition-colors hover:bg-soft"
              >
                Login
              </Link>
            )}
            <button
              type="button"
              className="rounded-full p-2 text-ink transition-colors hover:bg-soft md:hidden"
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
              className="rounded-[24px] border border-line bg-white p-3 shadow-[0_26px_60px_-24px_rgba(31,36,51,0.25)]"
            >
              <p className="px-3 pb-1 pt-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
                Product
              </p>
              {PRODUCT_ITEMS.map((item) => (
                <Link
                  key={item.section}
                  to="/"
                  state={{ scrollTo: item.section }}
                  onClick={() => setMenuOpen(false)}
                  className="block rounded-[14px] px-3 py-2.5 hover:bg-soft"
                >
                  <span className="block text-[15px] font-semibold text-ink">{item.title}</span>
                  <span className="mt-0.5 block text-[13px] leading-5 text-muted">{item.description}</span>
                </Link>
              ))}
              <div className="my-2 border-t border-line" />
              {NAV.map((item) => (
                <Link
                  key={item.label}
                  to={item.to}
                  state={item.section ? { scrollTo: item.section } : undefined}
                  onClick={() => setMenuOpen(false)}
                  className={`block rounded-[14px] px-3 py-2.5 text-[15px] font-semibold ${
                    isActive(item.to, item.section) ? 'bg-accent-soft text-rose' : 'text-ink hover:bg-soft'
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

      <footer className="border-t border-line bg-soft">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-8 px-5 py-12 sm:px-6 md:flex-row md:items-start md:justify-between">
          <div className="max-w-sm">
            <Logo />
            <p className="mt-3 text-[15px] leading-6 text-muted">
              Write a post once, fine-tune it for each platform and publish to all your connected
              accounts together.
            </p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-7 gap-y-3 text-[15px] text-muted">
            {FOOTER_LINKS.map((item) => (
              <Link
                key={item.label}
                to={item.to}
                state={item.section ? { scrollTo: item.section } : undefined}
                className="rounded-full transition-colors hover:text-rose"
              >
                {item.label}
              </Link>
            ))}
            <a href="mailto:hello@kinsopa.com" className="rounded-full transition-colors hover:text-rose">
              Contact
            </a>
          </nav>
          <p className="text-[15px] text-muted">© {new Date().getFullYear()} Kinsopa</p>
        </div>
      </footer>
    </div>
  );
}
