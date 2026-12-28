import Link from 'next/link';

import { AuthPage } from '@/features/auth/auth-page';
import { RegisterForm } from '@/features/auth/register-form';
import { textLink } from '@/features/auth/text-link';

export default async function RegisterPage({ searchParams }: PageProps<'/register'>) {
  const { email } = await searchParams;
  return (
    <AuthPage
      title="Create an account"
      description="Free for small teams. No card needed."
      footer={
        <>
          Already have an account?{' '}
          <Link href="/login" className={textLink}>
            Sign in
          </Link>
        </>
      }
    >
      <RegisterForm email={typeof email === 'string' ? email : undefined} />
    </AuthPage>
  );
}
