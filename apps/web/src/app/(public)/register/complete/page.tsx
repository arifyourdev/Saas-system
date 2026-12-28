import { AuthPage } from '@/features/auth/auth-page';
import { CompleteRegistrationForm } from '@/features/auth/register-form';

export default function CompleteRegistrationPage() {
  return (
    <AuthPage title="Finish your account">
      <CompleteRegistrationForm />
    </AuthPage>
  );
}
