'use client';

import { Dialog as Drawer } from '@base-ui/react/dialog';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  Bot,
  Check,
  ChevronsUpDown,
  CreditCard,
  FolderKanban,
  House,
  ListTodo,
  Menu as MenuIcon,
  Search,
  Settings,
  UsersRound,
  UserRound,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';

import { ok } from '@/api/client';
import { ApiError, describeError, isProblem, NoAnswer } from '@/api/problem';
import { UserMenu } from '@/features/account/user-menu';
import { useCanAsk } from '@/features/assistant/queries';
import { rememberOrganization } from '@/lib/last-organization';
import { useApi, useServices } from '@/services';
import { Button, ButtonLink, buttonClass, IconButton } from '@/ui/button';
import { Logo } from '@/ui/logo';
import { Menu, MenuGroup, MenuLink } from '@/ui/menu';
import { Notice } from '@/ui/notice';
import { Skeleton } from '@/ui/loaded';
import { Title } from '@/ui/title';
import { MfaRequired } from './mfa-required';
import { OrgProvider, useLivePlace, useOrg, useOrgState } from './org-context';
import { useOrganizations } from './organizations';

export function OrgShell({ orgId, children }: { orgId: string; children: ReactNode }) {
  const { state, error, queries } = useOrgState(orgId);
  const final = error instanceof ApiError && error.problem.status < 500 && error.code !== 'rate_limited';
  useLivePlace(orgId, null, state !== null && !final);
  useEffect(() => {
    if (state) rememberOrganization(orgId);
  }, [state, orgId]);

  if (isProblem(error, 'mfa_required')) return <MfaRequired />;
  if (error && (final || !state)) {
    return (
      <main className="mx-auto grid max-w-lg gap-4 p-6 pt-[15vh]">
        <Title />
        <Notice
          tone={final ? 'warn' : 'bad'}
          announce
          action={
            final ? (
              <ButtonLink size="sm" href="/orgs">
                Your organizations
              </ButtonLink>
            ) : (
              <Button
                size="sm"
                onClick={() => {
                  for (const query of queries) if (query.isError) void query.refetch();
                }}
              >
                Try again
              </Button>
            )
          }
        >
          {isProblem(error, 'not_found', 'forbidden', 'validation_failed')
            ? 'This organization does not exist, or you are not a member of it any more.'
            : describeError(error)}
        </Notice>
      </main>
    );
  }
  if (!state) {
    return (
      <div role="status" className="p-6">
        <Title />
        <span className="sr-only">Loading</span>
        <Skeleton rows={6} />
      </div>
    );
  }
  return (
    <OrgProvider state={state}>
      <Shell>{children}</Shell>
    </OrgProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [menuAt, setMenuAt] = useState<string | null>(null);
  // Going to another page closes the menu, because it was opened on this one.
  const menuOpen = menuAt === path;
  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only z-50 rounded-md bg-brand px-3 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <div className="sticky top-0 hidden h-dvh overflow-y-auto border-r border-line bg-sunken lg:block">
        <Sidebar />
      </div>
      <Drawer.Root
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuAt(open ? path : null);
        }}
      >
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-40 bg-black/35 lg:hidden" />
          <Drawer.Popup className="fixed inset-y-0 left-0 z-40 w-72 overflow-y-auto border-r border-line bg-sunken outline-none lg:hidden">
            <Drawer.Title className="sr-only">Menu</Drawer.Title>
            <Drawer.Close
              render={
                <IconButton label="Close menu" className="absolute top-2.5 right-2">
                  <X />
                </IconButton>
              }
            />
            <Sidebar inDrawer />
          </Drawer.Popup>
        </Drawer.Portal>
      </Drawer.Root>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-13 items-center gap-2 border-b border-line bg-panel px-3 sm:px-5">
          <IconButton
            label="Menu"
            className="lg:hidden"
            onClick={() => {
              setMenuAt(path);
            }}
          >
            <MenuIcon />
          </IconButton>
          <SearchField />
          <ConnectionNote />
          <div className="ml-auto flex items-center gap-1">
            <NotificationsLink />
            <UserMenu />
          </div>
        </header>
        <main id="content" tabIndex={-1} className="outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}

function Sidebar({ inDrawer = false }: { inDrawer?: boolean }) {
  const { orgId, can, keys } = useOrg();
  const api = useApi();
  const canAsk = useCanAsk();
  const base = `/orgs/${orgId}`;
  const projects = useQuery({
    queryKey: [...keys.projects, { mine: true, for: 'sidebar' }],
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects', {
          params: { path: { orgId }, query: { mine: 'true', limit: 20 } },
        }),
      ),
  });
  return (
    <div className="flex min-h-full flex-col gap-4 p-3">
      <div className={inDrawer ? 'pr-10' : undefined}>
        <OrganizationSwitcher />
      </div>
      <nav aria-label="Main" className="grid gap-4">
        <ul className="grid gap-0.5">
          <NavItem href={base} icon={<House />} exact>
            Home
          </NavItem>
          <NavItem href={`${base}/tasks`} icon={<ListTodo />}>
            Tasks
          </NavItem>
          <NavItem href={`${base}/projects`} icon={<FolderKanban />} exact>
            Projects
          </NavItem>
          <NavItem href={`${base}/members`} icon={<UserRound />}>
            Members
          </NavItem>
          <NavItem href={`${base}/teams`} icon={<UsersRound />}>
            Teams
          </NavItem>
          {canAsk ? (
            <NavItem href={`${base}/assistant`} icon={<Bot />}>
              Assistant
            </NavItem>
          ) : null}
          {can('billing.read') ? (
            <NavItem href={`${base}/settings/billing`} icon={<CreditCard />}>
              Plan and billing
            </NavItem>
          ) : null}
          <NavItem href={`${base}/settings`} icon={<Settings />} except={`${base}/settings/billing`}>
            Settings
          </NavItem>
        </ul>
        {projects.data && projects.data.data.length > 0 ? (
          <div className="grid gap-1">
            <h2 className="px-2 text-[0.8125rem] text-ink-soft">Your projects</h2>
            <ul className="grid gap-0.5">
              {projects.data.data.map(({ id, key, name }) => (
                <NavItem
                  key={id}
                  href={`${base}/projects/${id}`}
                  icon={<span className="w-8 truncate font-mono text-[0.6875rem] text-ink-soft">{key}</span>}
                >
                  {name}
                </NavItem>
              ))}
            </ul>
          </div>
        ) : null}
      </nav>
    </div>
  );
}

interface NavItemProps {
  href: string;
  icon: ReactNode;
  exact?: boolean;
  /** Has its own entry. */
  except?: string;
  children: ReactNode;
}

function NavItem({ href, icon, exact, except, children }: NavItemProps) {
  const path = usePathname();
  const within = !exact && path.startsWith(`${href}/`) && !(except && path.startsWith(except));
  const current = path === href || within;
  return (
    <li>
      <Link
        href={href}
        aria-current={current ? 'page' : undefined}
        className={clsx(
          'flex h-8 items-center gap-2.5 rounded-md px-2 pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:shrink-0',
          current
            ? 'bg-brand-wash font-medium text-brand-ink'
            : 'text-ink hover:bg-hover [&_svg]:text-ink-soft',
        )}
      >
        {icon}
        <span className="truncate">{children}</span>
      </Link>
    </li>
  );
}

function OrganizationSwitcher() {
  const { orgId, org } = useOrg();
  const { data } = useOrganizations();
  return (
    <Menu
      align="start"
      trigger={
        <Button look="quiet" className="w-full justify-start px-2! text-ink">
          <Logo className="size-6!" />
          <span className="min-w-0 flex-1 truncate text-left font-semibold">{org.name}</span>
          <ChevronsUpDown aria-hidden />
          <span className="sr-only">Switch organization</span>
        </Button>
      }
    >
      <MenuGroup label="Switch to">
        {(data ?? []).map(({ id, name }) => (
          <MenuLink key={id} href={`/orgs/${id}`}>
            <Check aria-hidden className={id === orgId ? '' : 'invisible'} />
            <span className="max-w-60 truncate">{name}</span>
          </MenuLink>
        ))}
      </MenuGroup>
      <MenuGroup label="More">
        <MenuLink href="/orgs">All organizations and invitations</MenuLink>
      </MenuGroup>
    </Menu>
  );
}

function SearchField() {
  const { orgId } = useOrg();
  const router = useRouter();
  return (
    <form
      role="search"
      className="w-full max-w-sm min-w-0"
      action={(data) => {
        const q = data.get('q');
        if (typeof q === 'string' && q.trim())
          router.push(`/orgs/${orgId}/tasks?q=${encodeURIComponent(q.trim())}`);
      }}
    >
      <label className="flex h-8 items-center gap-2 rounded-md border border-transparent bg-hover px-2.5 focus-within:border-line-strong focus-within:bg-panel pointer-coarse:h-10">
        <Search aria-hidden className="size-4 shrink-0 text-ink-soft" />
        <span className="sr-only">Search tasks</span>
        <input
          name="q"
          type="search"
          maxLength={200}
          placeholder="Search tasks, or go to WEB-42"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-soft pointer-coarse:text-base"
        />
      </label>
    </form>
  );
}

/** Says when live updates stopped, because then the screen may be out of date. Not during the first seconds. */
function ConnectionNote() {
  const { liveStatus } = useServices();
  const connected = useStore(liveStatus, (state) => state.connected);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (connected) return undefined;
    const timer = setTimeout(() => {
      setLate(true);
    }, 8_000);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [connected]);
  return (
    <p role="status" className="hidden text-[0.8125rem] whitespace-nowrap text-ink-soft md:block">
      {!connected && late ? 'Live updates are paused. Reconnecting…' : null}
    </p>
  );
}

function NotificationsLink() {
  const { orgId, keys } = useOrg();
  const api = useApi();
  const { data, error } = useQuery({
    queryKey: [...keys.notifications, 'unread'],
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/notifications/unread-count', { params: { path: { orgId } } })),
  });
  const count = data?.count ?? 0;
  const shown = count > 99 ? '99+' : String(count);
  return (
    <Link
      href={`/orgs/${orgId}/notifications`}
      aria-label={
        count === 0 || error instanceof NoAnswer ? 'Notifications' : `Notifications, ${shown} unread`
      }
      title="Notifications"
      className={buttonClass({ look: 'quiet', size: 'icon' }, 'relative')}
    >
      <Bell aria-hidden />
      {count > 0 ? (
        <span
          aria-hidden
          className="absolute -top-0.5 left-1/2 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[0.625rem] font-semibold text-white"
        >
          {shown}
        </span>
      ) : null}
    </Link>
  );
}
