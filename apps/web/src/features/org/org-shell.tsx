'use client';

import { Dialog as Drawer } from '@base-ui/react/dialog';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  Check,
  ChevronsUpDown,
  CreditCard,
  FolderKanban,
  House,
  ListTodo,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Sparkles,
  UsersRound,
  UserRound,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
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
import { useOpen } from '@/ui/dialog';
import { Notice } from '@/ui/notice';
import { Skeleton } from '@/ui/loaded';
import { Tile } from '@/ui/tile';
import { Title } from '@/ui/title';
import { NewTaskDialog } from '../tasks/new-task-dialog';
import { useHeadStart } from './head-start';
import { MfaRequired } from './mfa-required';
import { OrgProvider, useLivePlace, useOrg, useOrgState } from './org-context';
import { useOrganizations } from './organizations';
import { Search } from './search';
import { useSidebar } from './sidebar-store';

export function OrgShell({ orgId, children }: { orgId: string; children: ReactNode }) {
  const { state, error, queries } = useOrgState(orgId);
  useHeadStart(orgId);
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
  const { folded, toggle } = useSidebar();
  return (
    <div>
      <a
        href="#content"
        className="sr-only z-50 rounded-md bg-brand px-3 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-30 flex h-bar items-center gap-2 border-b border-line bg-chrome px-3">
        <IconButton
          label="Menu"
          className="lg:hidden"
          onClick={() => {
            setMenuAt(path);
          }}
        >
          <MenuIcon />
        </IconButton>
        <div className="hidden w-61 shrink-0 items-center gap-1 lg:flex">
          <IconButton label={folded ? 'Show the menu' : 'Hide the menu'} onClick={toggle}>
            {folded ? <PanelLeftOpen /> : <PanelLeftClose />}
          </IconButton>
          <OrganizationSwitcher />
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
          <Search />
          <CreateButton />
        </div>
        <ConnectionNote />
        <div className="flex shrink-0 items-center justify-end gap-1 lg:min-w-40">
          <AssistantLink />
          <NotificationsLink />
          <UserMenu />
        </div>
      </header>
      <Drawer.Root
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuAt(open ? path : null);
        }}
      >
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-40 bg-black/35 lg:hidden" />
          <Drawer.Popup className="fixed inset-y-0 left-0 z-40 w-72 overflow-y-auto border-r border-line bg-chrome outline-none lg:hidden">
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
      <div className={folded ? undefined : 'lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]'}>
        {folded ? null : (
          <div className="sticky top-bar hidden h-[calc(100dvh-var(--spacing-bar))] overflow-y-auto border-r border-line bg-chrome lg:block">
            <Sidebar />
          </div>
        )}
        <main id="content" tabIndex={-1} className="min-w-0 outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}

/** Adds a task from wherever someone is, to the project they are looking at. */
function CreateButton() {
  const creating = useOpen();
  const { projectId } = useParams<{ projectId?: string }>();
  return (
    <>
      <Button
        look="primary"
        size="sm"
        aria-label="Create a task"
        className="h-8.5 max-sm:w-9 max-sm:px-0"
        onClick={creating.show}
      >
        <Plus aria-hidden />
        <span className="max-sm:hidden">Create</span>
      </Button>
      <NewTaskDialog {...creating} projectId={projectId ?? null} />
    </>
  );
}

function AssistantLink() {
  const { orgId } = useOrg();
  if (!useCanAsk()) return null;
  return (
    <Link
      href={`/orgs/${orgId}/assistant`}
      aria-label="Ask the assistant"
      title="Ask the assistant"
      className={buttonClass({ look: 'quiet', size: 'icon' }, 'max-md:hidden')}
    >
      <Sparkles aria-hidden />
    </Link>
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
  const mine = projects.data?.data ?? [];
  return (
    <div className="flex min-h-full flex-col gap-4 p-3">
      {inDrawer ? (
        <div className="pr-10">
          <OrganizationSwitcher />
        </div>
      ) : null}
      <nav aria-label="Main" className="flex flex-1 flex-col gap-4">
        <ul className="grid gap-0.5">
          <NavItem href={base} icon={<House />} exact>
            Home
          </NavItem>
          <NavItem href={`${base}/tasks`} icon={<ListTodo />}>
            Tasks
          </NavItem>
          {canAsk ? (
            <NavItem href={`${base}/assistant`} icon={<Sparkles />}>
              Assistant
            </NavItem>
          ) : null}
        </ul>
        <ul className="grid gap-0.5">
          <NavItem href={`${base}/projects`} icon={<FolderKanban />} exact>
            Projects
          </NavItem>
          {mine.length > 0 ? (
            <li>
              <ul aria-label="Your projects" className="ml-4 grid gap-0.5 border-l border-line pl-2">
                {mine.map(({ id, key, name }) => (
                  <NavItem
                    key={id}
                    href={`${base}/projects/${id}`}
                    icon={<Tile id={id} text={key} size="xs" />}
                  >
                    {name}
                  </NavItem>
                ))}
              </ul>
            </li>
          ) : null}
        </ul>
        <ul className="grid gap-0.5">
          <NavItem href={`${base}/members`} icon={<UserRound />}>
            Members
          </NavItem>
          <NavItem href={`${base}/teams`} icon={<UsersRound />}>
            Teams
          </NavItem>
        </ul>
        <ul className="mt-auto grid gap-0.5 border-t border-line pt-3">
          {can('billing.read') ? (
            <NavItem href={`${base}/settings/billing`} icon={<CreditCard />}>
              Plan and billing
            </NavItem>
          ) : null}
          <NavItem href={`${base}/settings`} icon={<Settings />} except={`${base}/settings/billing`}>
            Settings
          </NavItem>
        </ul>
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
          'flex h-8 items-center gap-2.5 rounded-md px-2 font-medium transition-colors duration-100 pointer-coarse:h-11 [&_svg]:size-4 [&_svg]:shrink-0',
          current ? 'bg-brand-wash text-brand-ink' : 'text-ink-soft hover:bg-hover hover:text-ink',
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
        <Button look="quiet" size="sm" className="min-w-0 flex-1 justify-start px-1.5! text-ink">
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
    <p
      role="status"
      className="hidden rounded-full bg-warn-wash px-2.5 py-1 text-xs font-medium whitespace-nowrap text-warn empty:hidden md:block"
    >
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
          className="absolute -top-0.5 left-1/2 flex h-4 min-w-4 items-center justify-center rounded-full bg-bad px-1 text-[0.625rem] font-semibold text-panel ring-2 ring-chrome"
        >
          {shown}
        </span>
      ) : null}
    </Link>
  );
}
