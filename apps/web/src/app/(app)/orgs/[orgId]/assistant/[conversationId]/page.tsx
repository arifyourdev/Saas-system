import { ConversationPage } from '@/features/assistant/conversation-page';

export default async function Page({ params }: PageProps<'/orgs/[orgId]/assistant/[conversationId]'>) {
  const { conversationId } = await params;
  return <ConversationPage conversationId={conversationId} />;
}
