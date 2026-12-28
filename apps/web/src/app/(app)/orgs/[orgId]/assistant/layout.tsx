import { AssistantShell } from '@/features/assistant/assistant-shell';

export default function Layout({ children }: LayoutProps<'/orgs/[orgId]/assistant'>) {
  return <AssistantShell>{children}</AssistantShell>;
}
