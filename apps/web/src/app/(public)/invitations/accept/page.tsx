import { AcceptInvitation } from '@/features/auth/accept-invitation';
import { AuthPage } from '@/features/auth/auth-page';

export default function AcceptInvitationPage() {
  return (
    <AuthPage title="You are invited">
      <AcceptInvitation />
    </AuthPage>
  );
}
