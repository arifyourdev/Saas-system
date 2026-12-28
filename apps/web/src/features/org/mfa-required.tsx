'use client';

import { useMutation } from '@tanstack/react-query';

import { useServices } from '@/services';
import { Button, ButtonLink } from '@/ui/button';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Title } from '@/ui/title';
import { useProfile } from './organizations';

/** The organization asks for two-step sign-in, and this session was started without it. */
export function MfaRequired() {
  const { session } = useServices();
  const profile = useProfile();
  // The gate around every page then asks to sign in, and comes back here.
  const signOut = useMutation({ mutationFn: () => session.signOut() });
  return (
    <main className="mx-auto grid max-w-lg gap-5 p-6 pt-[15vh]">
      <Title text="Two-step sign-in needed" />
      <h1 className="text-xl font-semibold">This organization needs two-step sign-in</h1>
      <Loaded query={profile} skeleton={<Skeleton rows={2} />}>
        {({ mfaEnabled }) =>
          mfaEnabled ? (
            <>
              <p>You have it, but this session began without a code. Sign in again and enter one.</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  look="primary"
                  pending={signOut.isPending}
                  onClick={() => {
                    signOut.mutate();
                  }}
                >
                  Sign in again
                </Button>
                <ButtonLink href="/orgs">Your organizations</ButtonLink>
              </div>
            </>
          ) : (
            <>
              <p>
                Besides your password it asks for a code from an app on your phone. Setting it up takes about
                two minutes.
              </p>
              <div className="flex flex-wrap gap-2">
                <ButtonLink look="primary" href="/account/security">
                  Set it up
                </ButtonLink>
                <ButtonLink href="/orgs">Your organizations</ButtonLink>
              </div>
            </>
          )
        }
      </Loaded>
    </main>
  );
}
