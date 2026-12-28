'use client';

import { useSearchParams } from 'next/navigation';
import { ListChecks } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { formatDay, formatNumber } from '@/lib/format';
import { Page } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { useFirstProjects } from '../projects/queries';
import { Composer } from './composer';
import { useAssistant, useStart } from './queries';
import { RequestDialog, requests, type Request } from './requests';
import { featureNames } from './run-text';

const any = 'any';

/** A question, or something to prepare. */
export function AssistantStartPage() {
  const { orgId } = useOrg();
  const ask = useStart();
  const next = useStart();
  const [chosen, setChosen] = useState<string | null>(useSearchParams().get('project'));
  const [request, setRequest] = useState<Request | null>(null);
  const projects = useFirstProjects();
  return (
    <Page
      title="Assistant"
      width="text"
      description="Ask about your work, or let it prepare something. It sees what you can see, and changes nothing until you accept it."
    >
      <Composer
        draftName={`assistant/${orgId}`}
        label="Ask the assistant"
        placeholder="What is overdue? What did we decide about refunds?"
        pending={ask.isPending}
        autoFocus
        onSend={(text, clear) => {
          ask.mutate({ feature: 'chat', text, ...(chosen && { projectId: chosen }) }, { onSuccess: clear });
        }}
      >
        <Picker
          label="What the question is about"
          look="filter"
          searchable
          value={chosen ?? any}
          options={[
            { value: any, label: 'All your projects' },
            ...(projects.data ?? []).map(({ id, name, key }) => ({ value: id, label: name, hint: key })),
          ]}
          onChange={(value) => {
            setChosen(value === any ? null : value);
          }}
        />
      </Composer>
      <section className="grid gap-3">
        <h2 className="font-semibold">Or let it prepare something</h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          <Offer
            name={featureNames.next_actions}
            description="Your open tasks in the order that makes sense, and why."
            icon={<ListChecks aria-hidden />}
            disabled={next.isPending}
            onClick={() => {
              next.mutate({ feature: 'next_actions' });
            }}
          />
          {Object.entries(requests).map(([name, { description, Icon }]) => (
            <Offer
              key={name}
              name={featureNames[name as Request]}
              description={description}
              icon={<Icon aria-hidden />}
              onClick={() => {
                setRequest(name as Request);
              }}
            />
          ))}
        </ul>
      </section>
      <Credits />
      <RequestDialog
        request={request}
        projectId={chosen ?? undefined}
        onClose={() => {
          setRequest(null);
        }}
      />
    </Page>
  );
}

interface OfferProps {
  name: string;
  description: string;
  icon: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}

function Offer({ name, description, icon, disabled, onClick }: OfferProps) {
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="flex h-full w-full items-start gap-3 rounded-xl border border-line bg-panel p-3.5 text-left transition-shadow duration-150 hover:shadow-lift disabled:opacity-60"
      >
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-wash text-brand-ink [&_svg]:size-4.5"
        >
          {icon}
        </span>
        <span className="grid min-w-0 flex-1">
          <span className="font-medium">{name}</span>
          <span className="text-[0.8125rem] text-pretty text-ink-soft">{description}</span>
        </span>
      </button>
    </li>
  );
}

/** What is left, because a question that cannot be answered any more is a bad surprise. */
function Credits() {
  const { data } = useAssistant();
  if (!data) return null;
  const { limit, used, memberLimit, usedByYou, renewsOn } = data.credits;
  if (limit === null && memberLimit === null) return null;
  return (
    <p className="text-[0.8125rem] text-ink-soft">
      {limit === null
        ? ''
        : `Your organization used ${formatNumber(used)} of ${formatNumber(limit)} AI credits this month. `}
      {memberLimit === null
        ? ''
        : `You used ${formatNumber(usedByYou)} of the ${formatNumber(memberLimit)} that each person has. `}
      They start again on {formatDay(renewsOn)}.
    </p>
  );
}
