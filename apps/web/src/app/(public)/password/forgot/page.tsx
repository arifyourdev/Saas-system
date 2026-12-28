import Link from 'next/link';

import { AuthPage } from '@/features/auth/auth-page';
import { ForgotPasswordForm } from '@/features/auth/register-form';
import { textLink } from '@/features/auth/text-link';

export default function ForgotPasswordPage() {
  return (
    <AuthPage
      title="Choose a new password"
      description="Enter your email address, and we send you a link."
      footer={
        <Link href="/login" className={textLink}>
          Back to sign in
        </Link>
      }
    >
      <ForgotPasswordForm />
    </AuthPage>
  );
}
