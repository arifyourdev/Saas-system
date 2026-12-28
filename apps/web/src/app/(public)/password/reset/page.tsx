import { AuthPage } from '@/features/auth/auth-page';
import { ResetPasswordForm } from '@/features/auth/register-form';

export default function ResetPasswordPage() {
  return (
    <AuthPage title="Choose a new password">
      <ResetPasswordForm />
    </AuthPage>
  );
}
