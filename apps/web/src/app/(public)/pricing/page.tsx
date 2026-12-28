import { planListSchema, type Plan } from '@saas/contracts';
import { connection } from 'next/server';

import { PricingTable } from '@/features/public/pricing-table';
import { PublicShell } from '@/features/public/public-shell';
import { internalApiUrl } from '@/lib/config';
import { Notice } from '@/ui/notice';
import { Title } from '@/ui/title';

/** Read on the server, so that a search engine sees the prices too. Null if the API does not answer. */
async function readPlans(): Promise<Plan[] | null> {
  // Never while building, because no API runs there.
  await connection();
  try {
    const response = await fetch(`${internalApiUrl()}/v1/plans`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok ? planListSchema.parse(await response.json()).data : null;
  } catch (error) {
    // eslint-disable-next-line no-console -- The log of this server.
    console.error('Could not read the plans', error);
    return null;
  }
}

export default async function PricingPage() {
  const plans = await readPlans();
  return (
    <PublicShell>
      <Title text="Pricing" />
      <div className="grid gap-10 pt-12 sm:pt-20">
        <div className="grid justify-items-center gap-4 text-center">
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Pricing</h1>
          <p className="max-w-prose text-base text-pretty text-ink-soft">
            Every organization starts with the Free plan and can stay there. Owners change the plan in the
            settings, and a first paid plan begins with a free trial.
          </p>
        </div>
        {plans ? (
          <PricingTable plans={plans} />
        ) : (
          <Notice tone="warn">The prices cannot be shown now. Try again in a minute.</Notice>
        )}
      </div>
    </PublicShell>
  );
}
