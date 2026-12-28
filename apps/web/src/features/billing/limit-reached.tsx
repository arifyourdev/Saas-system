import Link from 'next/link';

import { describeError } from '@/api/problem';
import { useOrg } from '../org/org-context';

/** A limit of the plan. Says who can do something about it. */
export function LimitReached({ error }: { error: Error }) {
  const { orgId, can } = useOrg();
  return (
    <>
      {describeError(error)}{' '}
      {can('billing.manage') ? (
        <Link href={`/orgs/${orgId}/settings/billing`} className="font-medium underline">
          See plans
        </Link>
      ) : (
        'An owner of the organization can change the plan.'
      )}
    </>
  );
}
