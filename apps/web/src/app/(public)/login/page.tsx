import Link from 'next/link';
import { Suspense } from 'react';

import { AuthPage } from '@/features/auth/auth-page';
import { SignInForm } from '@/features/auth/sign-in-form';
import { textLink } from '@/features/auth/text-link';

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { step } = await searchParams;
  return (
    <AuthPage
      title="Sign in"
      footer={
        <>
          New here?{' '}
          <Link href="/register" className={textLink}>
            Create an account
          </Link>
        </>
      }
    >
      <Suspense>
        <SignInForm startWithCode={step === 'code'} />
      </Suspense>
    </AuthPage>
  );
}
