import { SettingsShell } from '@/features/settings/settings-shell';

export default function Layout({ children }: LayoutProps<'/orgs/[orgId]/settings'>) {
  return <SettingsShell>{children}</SettingsShell>;
}
