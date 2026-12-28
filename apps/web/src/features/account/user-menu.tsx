'use client';

import { useMutation } from '@tanstack/react-query';
import { Building2, CircleUserRound, LogOut } from 'lucide-react';
import { useState } from 'react';

import { describeError } from '@/api/problem';
import { applyTheme, currentTheme, type Theme } from '@/lib/theme';
import { useServices } from '@/services';
import { Avatar, initials } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { Menu, MenuGroup, MenuItem, MenuLink, MenuRadio } from '@/ui/menu';
import { useProfile } from '../org/organizations';

export function UserMenu() {
  const { session, toasts } = useServices();
  const { data: me } = useProfile();
  const [theme, setTheme] = useState<Theme>(currentTheme);
  const signOut = useMutation({
    mutationFn: () => session.signOut(),
    onError: (error) => {
      toasts.bad(describeError(error));
    },
  });
  return (
    <Menu
      trigger={
        <Button
          look="quiet"
          size="icon"
          // With the letters that it shows, so that someone who speaks to the computer can say them.
          aria-label={me ? `Your account, ${initials(me.displayName)}` : 'Your account'}
          className="rounded-full"
        >
          <Avatar person={me ? { userId: me.id, displayName: me.displayName } : null} size="md" />
        </Button>
      }
    >
      <MenuGroup label={me?.email ?? 'Your account'}>
        <MenuLink href="/account">
          <CircleUserRound aria-hidden />
          Account settings
        </MenuLink>
        <MenuLink href="/orgs">
          <Building2 aria-hidden />
          Organizations
        </MenuLink>
      </MenuGroup>
      <MenuRadio
        label="Colors"
        value={theme}
        onChange={(next) => {
          setTheme(next);
          applyTheme(next);
        }}
        options={[
          { value: 'system', label: 'As on this device' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
      <MenuGroup label="Session">
        <MenuItem
          onClick={() => {
            signOut.mutate();
          }}
        >
          <LogOut aria-hidden />
          Sign out
        </MenuItem>
      </MenuGroup>
    </Menu>
  );
}
