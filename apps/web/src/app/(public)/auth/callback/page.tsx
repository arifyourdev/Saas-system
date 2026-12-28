import { Suspense } from 'react';

import { AuthPage } from '@/features/auth/auth-page';
import { OAuthResult } from '@/features/auth/oauth-result';

export default function CallbackPage() {
  return (
    <AuthPage title="Signing in">
      <Suspense>
        <OAuthResult />
      </Suspense>
    </AuthPage>
  );
}
