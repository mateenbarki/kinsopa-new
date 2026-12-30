import { NavLink, Outlet } from 'react-router-dom';
import { PageHeader } from '../../../components/ui/Card';

const SECTIONS = [
  { to: 'profile', label: 'Profile' },
  { to: 'workspace', label: 'Workspace' },
  { to: 'members', label: 'Members' },
  { to: 'billing', label: 'Billing' },
  { to: 'usage', label: 'Usage' },
  { to: 'danger', label: 'Delete account and data' },
];

export function SettingsLayout() {
  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className="mb-5 flex flex-wrap gap-1">
        {SECTIONS.map((section) => (
          <NavLink
            key={section.to}
            to={section.to}
            className={({ isActive }) =>
              `rounded-control px-3 py-2 text-[13px] transition-colors ${
                isActive ? 'bg-accent-soft font-semibold text-deep-pink' : 'font-medium text-muted hover:bg-soft hover:text-ink'
              }`
            }
          >
            {section.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
