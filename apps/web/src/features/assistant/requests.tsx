'use client';

import type { AiFeature, StartRun } from '@saas/contracts';
import { startRunSchema } from '@saas/contracts';
import { FileText, Flag, ListPlus, Milestone, NotebookText, TimerReset, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import type { z } from 'zod';

import { isProblem } from '@/api/problem';
import { useServices } from '@/services';
import { Button } from '@/ui/button';
import { Dialog } from '@/ui/dialog';
import { TextAreaField } from '@/ui/field';
import { Form } from '@/ui/form';
import { PickerField } from '@/ui/picker';
import { LimitReached } from '../billing/limit-reached';
import { useFirstProjects } from '../projects/queries';
import { useStart } from './queries';
import { featureNames } from './run-text';
import { readTranscript, transcriptTypes } from './transcript';

/** What someone can ask for without a conversation. */
export type Request = Exclude<AiFeature, 'chat' | 'search' | 'next_actions'>;
interface About {
  description: string;
  Icon: LucideIcon;
  submitLabel: string;
  text?: { label: string; hint: string; file?: boolean };
  days?: boolean;
  /** Makes sense without a project too. */
  anywhere?: boolean;
}

export const requests: Record<Request, About> = {
  planning: {
    description: 'Milestones and tasks in a sensible order, from a goal.',
    Icon: Milestone,
    submitLabel: 'Suggest a plan',
    text: {
      label: 'What do you want to reach?',
      hint: 'The goal, the date, who takes part, and what is decided already. The more it knows, the better the plan.',
    },
  },
  task_generation: {
    description: 'From an email, a description or a list of requirements.',
    Icon: ListPlus,
    submitLabel: 'Suggest tasks',
    text: { label: 'What is needed?', hint: 'Paste a text, or write a few sentences.' },
  },
  summary: {
    description: 'Decisions, actions and open questions from notes or a transcript.',
    Icon: NotebookText,
    submitLabel: 'Summarize',
    text: {
      label: 'Notes or transcript',
      hint: 'Paste them, or choose a file. Everything in it is sent to the assistant.',
      file: true,
    },
    anywhere: true,
  },
  prioritization: {
    description: 'Which open tasks matter most, and why.',
    Icon: Flag,
    submitLabel: 'Suggest priorities',
  },
  delay_analysis: {
    description: 'What is late or will be, and what holds it up.',
    Icon: TimerReset,
    submitLabel: 'Find delays',
  },
  progress_report: {
    description: 'What happened, what comes next, and the risks.',
    Icon: FileText,
    submitLabel: 'Write report',
    days: true,
  },
};

/** Whether it can start with a click, once the project is known. */
export const needsNothingMore = (request: Request): boolean =>
  !requests[request].text && !requests[request].days;

const periods = [7, 14, 30, 90];
const anywhere = 'none';

interface RequestDialogProps {
  request: Request | null;
  onClose: () => void;
  /** Left out if the person still has to choose. */
  projectId?: string | undefined;
  /** To begin with, such as what came out of a meeting. */
  text?: string | undefined;
}

export function RequestDialog({ request, onClose, ...rest }: RequestDialogProps) {
  // Keeps its content while it fades out.
  const [last, setLast] = useState(request);
  if (request !== null && request !== last) setLast(request);
  const shown = request ?? last;
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={shown ? featureNames[shown] : ''}
      description={shown ? requests[shown].description : undefined}
      wide={shown !== null && requests[shown].text !== undefined}
    >
      {shown ? <RequestForm key={shown} request={shown} onDone={onClose} {...rest} /> : null}
    </Dialog>
  );
}

interface RequestFormProps extends Omit<RequestDialogProps, 'request' | 'onClose'> {
  request: Request;
  onDone: () => void;
}

function RequestForm({ request, projectId: given, text: initialText = '', onDone }: RequestFormProps) {
  const about = requests[request];
  const projects = useFirstProjects();
  const start = useStart({ quiet: true, onDone });
  const [chosen, setChosen] = useState<string | null>(null);
  const [days, setDays] = useState('7');
  const [text, setText] = useState(initialText);
  const projectId = given ?? chosen ?? undefined;
  return (
    <Form<z.ZodType<StartRun>>
      schema={startRunSchema}
      prepare={() => ({
        feature: request,
        ...(projectId !== undefined && projectId !== anywhere && { projectId }),
        ...(about.text && { text }),
        ...(about.days && { days: Number(days) }),
      })}
      describe={(error) => (isProblem(error, 'limit_reached') ? <LimitReached error={error} /> : null)}
      submitLabel={about.submitLabel}
      submit={start.mutateAsync}
    >
      {given ? null : (
        <PickerField
          name="projectId"
          label="Project"
          searchable
          placeholder={projects.isPending ? 'Loading' : 'Choose a project'}
          options={[
            ...(about.anywhere ? [{ value: anywhere, label: 'No project' }] : []),
            ...(projects.data ?? []).map(({ id, name, key }) => ({ value: id, label: name, hint: key })),
          ]}
          value={chosen ?? (about.anywhere ? anywhere : null)}
          onChange={setChosen}
        />
      )}
      {about.text ? (
        <TextAreaField
          name="text"
          label={about.text.label}
          hint={about.text.hint}
          rows={10}
          autoFocus
          value={text}
          onValueChange={setText}
        />
      ) : null}
      {about.text?.file ? <FileButton onText={setText} /> : null}
      {about.days ? (
        <PickerField
          name="days"
          label="Period"
          options={periods.map((period) => ({ value: String(period), label: `The last ${period} days` }))}
          value={days}
          onChange={setDays}
        />
      ) : null}
    </Form>
  );
}

const largestFile = 5 * 1024 * 1024;

/** Reads a file here in the browser. Only the text of it is sent, and only when the form is. */
function FileButton({ onText }: { onText: (text: string) => void }) {
  const { toasts } = useServices();
  const input = useRef<HTMLInputElement>(null);
  const read = async (file: File) => {
    if (file.size > largestFile) {
      toasts.bad('This file is too large for a transcript.');
      return;
    }
    const text = readTranscript(file.name, await file.text());
    if (text === '' || text.includes('\0')) toasts.bad('There is no text in this file that can be read.');
    else onText(text);
  };
  return (
    <div>
      <input
        ref={input}
        type="file"
        hidden
        accept={transcriptTypes.join(',')}
        onChange={({ target }) => {
          const file = target.files?.[0];
          // The same file can be chosen again.
          target.value = '';
          if (file) void read(file);
        }}
      />
      <Button
        size="sm"
        onClick={() => {
          input.current?.click();
        }}
      >
        <FileText aria-hidden />
        Choose a text or subtitle file
      </Button>
    </div>
  );
}
