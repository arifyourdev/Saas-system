'use client';

import type { NotificationType, Preference } from '@saas/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useApi } from '@/services';
import { Switch } from '@/ui/field';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Section, Table } from '@/ui/page';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';

const explained: Partial<Record<NotificationType, string>> = {
  'task.assigned': 'You are given a task',
  'task.due_soon': 'A task of yours is due tomorrow',
  'task.status_changed': 'A task you watch moves to another status',
  'comment.mentioned': 'Someone names you in a comment',
  'comment.created': 'Someone comments on a task you watch',
  'project.added': 'You are added to a project',
  'file.rejected': 'A file you added is refused by the virus scan',
  'billing.payment_failed': 'A payment fails',
  'billing.trial_ending': 'The free trial ends soon',
  'billing.plan_ended': 'The paid plan ends',
  'usage.warned': 'Storage or AI credits are nearly used up',
  'ai.proposal_waiting': 'Suggestions of the assistant wait for your decision',
};

export function NotificationSettingsPage() {
  const api = useApi();
  const { orgId, org, can, keys } = useOrg();
  const preferences = useQuery({
    queryKey: keys.preferences,
    queryFn: async () =>
      (await ok(api.GET('/v1/orgs/{orgId}/notification-preferences', { params: { path: { orgId } } }))).data,
  });
  return (
    <>
      <Title text="Your notifications" />
      <Section
        title="Your notifications"
        description={`What you hear about in ${org.name}, and how. This is only for you. What you do yourself is never reported to you.`}
      >
        <Loaded query={preferences} skeleton={<Skeleton rows={7} />}>
          {(list) => (
            <Table label="Your notifications" head={['When', 'Here', 'By email']}>
              {list
                .filter(({ type }) => can('billing.read') || !/^(billing|usage)\./.test(type))
                .map((preference) => (
                  <PreferenceRow key={preference.type} preference={preference} />
                ))}
            </Table>
          )}
        </Loaded>
      </Section>
    </>
  );
}

function PreferenceRow({ preference }: { preference: Preference }) {
  const { orgId, keys } = useOrg();
  const queryClient = useQueryClient();
  const { type, inApp, email } = preference;
  const save = useAction({
    run: (api, body: { inApp: boolean; email: boolean }) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/notification-preferences/{type}', {
          params: { path: { orgId, type } },
          body,
        }),
      ),
    stale: [keys.preferences],
    onDone: (saved) => {
      queryClient.setQueryData<Preference[]>(keys.preferences, (list) =>
        list?.map((one) => (one.type === saved.type ? saved : one)),
      );
    },
  });
  // Shows the choice at once. If saving fails, the switch goes back.
  const shown = save.isPending ? save.variables : { inApp, email };
  const name = explained[type] ?? type;
  return (
    <tr>
      <th scope="row" className="px-3 py-2.5 font-normal sm:px-4">
        {name}
      </th>
      <td className="w-24">
        <Switch
          name={`${type}.inApp`}
          label={`${name}: here`}
          hideLabel
          checked={shown.inApp}
          disabled={save.isPending}
          onCheckedChange={(checked) => {
            save.mutate({ ...shown, inApp: checked });
          }}
        />
      </td>
      <td className="w-24">
        <Switch
          name={`${type}.email`}
          label={`${name}: by email`}
          hideLabel
          checked={shown.email}
          disabled={save.isPending}
          onCheckedChange={(checked) => {
            save.mutate({ ...shown, email: checked });
          }}
        />
      </td>
    </tr>
  );
}
