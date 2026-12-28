import { OrgShell } from '@/features/org/org-shell';

export default async function OrgLayout({ children, params }: LayoutProps<'/orgs/[orgId]'>) {
  const { orgId } = await params;
  return <OrgShell orgId={orgId}>{children}</OrgShell>;
}
