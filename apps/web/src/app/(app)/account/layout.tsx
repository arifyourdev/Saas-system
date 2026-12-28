import { AccountShell } from '@/features/account/account-shell';

export default function Layout({ children }: LayoutProps<'/account'>) {
  return <AccountShell>{children}</AccountShell>;
}
