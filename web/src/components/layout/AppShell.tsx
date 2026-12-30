import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  CalendarDays,
  ChevronsUpDown,
  CircleUserRound,
  Home,
  Link2,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Settings,
  SquarePen,
  X,
} from 'lucide-react';
import { Logo } from '../Logo';
import { Button } from '../ui/Button';
import { NewDraftDialog } from '../NewDraftDialog';
import { useAuthState } from '../../lib/auth';
import { useWorkspaceState } from '../../lib/workspace';
import { useCreateWorkspace } from '../../lib/queries';
import { ApiClientError } from '../../lib/api';
import { useToast } from '../ui/Toast';
import { Dialog } from '../ui/Dialog';
import { TextInput } from '../ui/Field';

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
  comingSoon?: boolean;
}

const PRIMARY_NAV: NavItem[] = [
  { to: '/app/home', label: 'Home', icon: Home },
  { to: '/app/posts', label: 'Posts', icon: SquarePen },
  { to: '/app/calendar', label: 'Calendar', icon: CalendarDays, comingSoon: true },
  { to: '/app/analytics', label: 'Analytics', icon: BarChart3, comingSoon: true },
  { to: '/app/connections', label: 'Connections', icon: Link2 },
];

const MOBILE_NAV: NavItem[] = [
  { to: '/app/home', label: 'Home', icon: Home },
  { to: '/app/posts', label: 'Posts', icon: SquarePen },
  { to: '/app/connections', label: 'Connections', icon: Link2 },
];

function NavRow({ item, onNavigate }: { item: NavItem; onNavigate?: () => void }) {
  return (
    <NavLink
      to={item.to}
      onClick={onNavigate}
      className={({ isActive }) =>
        `relative flex items-center gap-2.5 rounded-control py-2 pl-3.5 pr-2 text-[13.5px] transition-colors ${
          isActive ? 'bg-[#f1f2ee] font-medium text-ink' : 'text-muted hover:bg-[#f6f7f3] hover:text-ink'
        }`
      }
    >
      {({ isActive }) => (
        <>
          {isActive ? (
            <span
              className="gradient-thread absolute inset-y-1.5 left-0 w-[3px] rounded-full"
              aria-hidden="true"
            />
          ) : null}
          <item.icon className="size-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{item.label}</span>
          {item.comingSoon ? (
            <span className="rounded-full border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">
              Soon
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
}

function WorkspaceSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const { workspaces, workspace, setWorkspaceId } = useWorkspaceState();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const createWorkspace = useCreateWorkspace();
  const toast = useToast();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocumentClick(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDocumentClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocumentClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex w-full items-center gap-2 rounded-control border border-line bg-surface px-2.5 py-2 text-left hover:bg-canvas"
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-deep-green text-[11px] font-semibold text-white">
          {(workspace?.name ?? 'K').slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink">
            {workspace?.name ?? 'No workspace yet'}
          </span>
          <span className="block truncate text-[11px] capitalize text-muted">
            {workspace?.role ?? 'Create one to start'}
          </span>
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 rounded-card border border-line bg-surface py-1.5 shadow-[0_14px_38px_-16px_rgba(23,33,29,0.35)]"
        >
          {workspaces.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setWorkspaceId(item.id);
                setOpen(false);
                onNavigate?.();
              }}
              className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-canvas ${
                item.id === workspace?.id ? 'font-medium text-ink' : 'text-muted'
              }`}
            >
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 text-[11px] capitalize text-muted">{item.role}</span>
            </button>
          ))}
          {workspaces.length === 0 ? (
            <p className="px-3 py-2 text-[13px] text-muted">No workspaces yet.</p>
          ) : null}
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setCreating(true);
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink hover:bg-canvas"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            New workspace
          </button>
        </div>
      ) : null}

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New workspace"
        description="Workspaces keep accounts, posts and people separate."
        busy={createWorkspace.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreating(false)} disabled={createWorkspace.isPending}>
              Cancel
            </Button>
            <Button
              loading={createWorkspace.isPending}
              disabled={name.trim().length < 2}
              onClick={() =>
                createWorkspace.mutate(name.trim(), {
                  onSuccess: (result) => {
                    setWorkspaceId(result.workspace.id);
                    setName('');
                    setCreating(false);
                    toast.success('Workspace created.');
                  },
                  onError: (error) =>
                    toast.error(
                      error instanceof ApiClientError ? error.message : 'The workspace could not be created.',
                    ),
                })
              }
            >
              Create workspace
            </Button>
          </>
        }
      >
        <TextInput
          label="Workspace name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. North Studio"
          maxLength={60}
          autoFocus
        />
      </Dialog>
    </div>
  );
}

export function AppShell() {
  const { workspaceId, workspace, me } = useWorkspaceState();
  const { user, signOut } = useAuthState();
  const [composeOpen, setComposeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  const usageLabel = workspace ? `${workspace.planKey} plan` : 'No workspace';

  return (
    <div className="min-h-screen bg-canvas">
      <a
        href="#main"
        className="sr-only sr-only-focusable absolute left-4 top-4 z-50 rounded-control bg-surface px-3 py-2 text-sm"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-[248px] flex-col border-r border-line bg-surface lg:flex">
        <div className="px-4 pb-3 pt-4">
          <Logo to="/app/home" />
        </div>

        <div className="px-3">
          <WorkspaceSwitcher />
        </div>

        <div className="px-3 pt-3">
          <Button
            className="w-full"
            onClick={() => setComposeOpen(true)}
            icon={<Plus className="size-4" aria-hidden="true" />}
          >
            Create
          </Button>
        </div>

        <nav aria-label="Main" className="mt-4 flex-1 space-y-0.5 overflow-y-auto px-2">
          {PRIMARY_NAV.map((item) => (
            <NavRow key={item.to} item={item} />
          ))}
        </nav>

        <div className="space-y-1 border-t border-line px-3 py-3">
          <div className="mb-2 rounded-control bg-canvas px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-muted">
              <span className="capitalize">{usageLabel}</span>
              <span>{workspace ? `${me?.limits.publishesPerMonth ?? '∞'} / mo` : '—'}</span>
            </div>
            <p className="mt-1 text-[11px] text-muted">
              {workspace
                ? `${me?.limits.workspacesUsed ?? 0} of ${me?.limits.workspaceLimit ?? 1} workspaces`
                : 'Create a workspace to begin'}
            </p>
          </div>

          <Link
            to="/app/settings/profile"
            className="flex items-center gap-2.5 rounded-control px-3 py-2 text-[13.5px] text-muted hover:bg-[#f6f7f3] hover:text-ink"
          >
            <Settings className="size-4" aria-hidden="true" />
            Settings
          </Link>

          <div className="flex items-center gap-2.5 rounded-control px-3 py-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#eef0ea] text-[11px] font-semibold text-ink">
              {user?.imageUrl ? (
                <img src={user.imageUrl} alt="" className="size-7 rounded-full object-cover" />
              ) : (
                (user?.name ?? user?.email ?? 'K').slice(0, 1).toUpperCase()
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-ink">
                {user?.name ?? 'Your account'}
              </span>
              <span className="block truncate text-[11px] text-muted">{user?.email}</span>
            </span>
            <button
              type="button"
              onClick={() => void signOut().then(() => navigate('/'))}
              className="rounded-control p-1.5 text-muted hover:bg-canvas hover:text-ink"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="size-4" aria-hidden="true" />
            </button>
          </div>

          <a
            href="mailto:feedback@kinsopa.com?subject=Kinsopa%20feedback"
            className="flex items-center gap-2.5 rounded-control px-3 py-2 text-[13.5px] text-muted hover:bg-[#f6f7f3] hover:text-ink"
          >
            <MessageSquare className="size-4" aria-hidden="true" />
            Feedback
          </a>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur lg:hidden">
        <Logo to="/app/home" size={24} />
        <div className="flex items-center gap-2">
          <span className="max-w-[140px] truncate text-[13px] font-medium text-ink">
            {workspace?.name ?? 'Kinsopa'}
          </span>
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="rounded-control border border-line p-1.5 text-muted"
            aria-label="Open menu"
          >
            <Menu className="size-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <main id="main" className="px-4 pb-28 pt-5 sm:px-6 lg:ml-[248px] lg:px-10 lg:pb-16 lg:pt-8">
        <div className="mx-auto w-full max-w-5xl">
          <Outlet context={{ openCompose: () => setComposeOpen(true) }} />
        </div>
      </main>

      {/* Mobile bottom bar */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {MOBILE_NAV.slice(0, 2).map((item) => (
          <MobileTab key={item.to} item={item} />
        ))}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => setComposeOpen(true)}
            className="-mt-5 flex size-12 items-center justify-center rounded-full bg-deep-green text-white shadow-[0_8px_20px_-8px_rgba(15,107,74,0.7)]"
            aria-label="Create"
          >
            <Plus className="size-5" aria-hidden="true" />
          </button>
        </div>
        <MobileTab item={MOBILE_NAV[2]!} />
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className="flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] text-muted"
        >
          <CircleUserRound className="size-5" aria-hidden="true" />
          More
        </button>
      </nav>

      <Dialog open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <div className="space-y-1">
          <WorkspaceSwitcher onNavigate={() => setMoreOpen(false)} />
          <div className="pt-2">
            {PRIMARY_NAV.map((item) => (
              <NavRow key={item.to} item={item} onNavigate={() => setMoreOpen(false)} />
            ))}
          </div>
          <div className="border-t border-line pt-2">
            <Link
              to="/app/settings/profile"
              onClick={() => setMoreOpen(false)}
              className="flex items-center gap-2.5 rounded-control px-3 py-2 text-[13.5px] text-muted"
            >
              <Settings className="size-4" aria-hidden="true" />
              Settings
            </Link>
            <a
              href="mailto:feedback@kinsopa.com?subject=Kinsopa%20feedback"
              className="flex items-center gap-2.5 rounded-control px-3 py-2 text-[13.5px] text-muted"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Feedback
            </a>
            <button
              type="button"
              onClick={() => void signOut().then(() => navigate('/'))}
              className="flex w-full items-center gap-2.5 rounded-control px-3 py-2 text-left text-[13.5px] text-muted"
            >
              <LogOut className="size-4" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </div>
      </Dialog>

      <NewDraftDialog open={composeOpen} onClose={() => setComposeOpen(false)} workspaceId={workspaceId} />
    </div>
  );
}

function MobileTab({ item }: { item: NavItem }) {
  return (
    <NavLink
      to={item.to}
      className={({ isActive }) =>
        `relative flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] ${
          isActive ? 'text-ink' : 'text-muted'
        }`
      }
    >
      {({ isActive }) => (
        <>
          {isActive ? (
            <span className="gradient-thread absolute inset-x-4 top-0 h-[3px] rounded-full" aria-hidden="true" />
          ) : null}
          <item.icon className="size-5" aria-hidden="true" />
          {item.label}
        </>
      )}
    </NavLink>
  );
}
