import { ChartPie, History, Radio, ShieldCheck, Sparkles, SquareKanban, type LucideIcon } from 'lucide-react';

import { BoardPicture } from '@/features/public/board-picture';
import { PublicShell } from '@/features/public/public-shell';
import { ButtonLink } from '@/ui/button';
import { Title } from '@/ui/title';

const points: { Icon: LucideIcon; title: string; text: string }[] = [
  {
    Icon: SquareKanban,
    title: 'One place for the work',
    text: 'Tasks have an owner, a due date, subtasks and files. Look at them as a board or as a list, and find any of them by typing a few words.',
  },
  {
    Icon: ChartPie,
    title: 'See how it is going',
    text: 'Every project has a summary: what got finished this week, what is late, who has too much, and how far the next milestone is.',
  },
  {
    Icon: Radio,
    title: 'Always up to date',
    text: 'When someone moves a card or writes a comment, everyone sees it within a second or two. You see who else is looking at a project.',
  },
  {
    Icon: Sparkles,
    title: 'An assistant that asks first',
    text: 'It answers questions about your work and prepares plans, tasks and reports. Nothing changes until you accept it.',
  },
  {
    Icon: ShieldCheck,
    title: 'The right people see it',
    text: 'Give a person or a whole team a role in a project. Private projects stay private, and you can make roles of your own.',
  },
  {
    Icon: History,
    title: 'Nothing gets lost',
    text: 'Every task keeps its history, and every change to members and access is written down for administrators.',
  },
];

export default function LandingPage() {
  return (
    <PublicShell>
      <Title />
      <div className="grid gap-20 pt-12 sm:gap-28 sm:pt-20">
        <section className="grid gap-12 sm:gap-16">
          <div className="grid justify-items-center gap-6 text-center">
            <h1 className="max-w-3xl text-4xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-6xl">
              See what your team is doing, and what comes next
            </h1>
            <p className="max-w-xl text-base text-pretty text-ink-soft sm:text-lg">
              Plan projects, share the work and follow it until it is done. Free for small teams, without a
              credit card.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <ButtonLink look="primary" href="/register">
                Create an account
              </ButtonLink>
              <ButtonLink href="/pricing">See the plans</ButtonLink>
            </div>
          </div>
          <BoardPicture />
        </section>
        <section aria-label="What it does" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {points.map(({ Icon, title, text }) => (
            <div
              key={title}
              className="grid content-start gap-3 rounded-xl border border-line bg-panel p-5 sm:p-6"
            >
              <span
                aria-hidden
                className="grid size-10 place-items-center rounded-lg bg-brand-wash text-brand-ink"
              >
                <Icon className="size-5" />
              </span>
              <h2 className="text-base font-semibold tracking-tight">{title}</h2>
              <p className="text-pretty text-ink-soft">{text}</p>
            </div>
          ))}
        </section>
        <section className="grid justify-items-center gap-5 rounded-xl bg-brand px-6 py-12 text-center text-white sm:py-16">
          <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
            Set up your first project in a few minutes
          </h2>
          <ButtonLink href="/register">Start for free</ButtonLink>
        </section>
      </div>
    </PublicShell>
  );
}
