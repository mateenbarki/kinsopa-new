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
      <nav aria-label="Settings" className="mb-5 flex flex-wrap gap-1 border-b border-line">
        {SECTIONS.map((section) => (
          <NavLink
            key={section.to}
            to={section.to}
            className={({ isActive }) =>
              `relative px-3 py-2 text-[13px] font-medium ${isActive ? 'text-ink' : 'text-muted hover:text-ink'}`
            }
          >
            {({ isActive }) => (
              <>
                {section.label}
                {isActive ? (
                  <span
                    className="gradient-thread absolute inset-x-2 bottom-0 h-[3px] rounded-full"
                    aria-hidden="true"
                  />
                ) : null}
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}
