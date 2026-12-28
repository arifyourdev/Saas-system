import { BoardPicture } from '@/features/public/board-picture';
import { PublicShell } from '@/features/public/public-shell';
import { ButtonLink } from '@/ui/button';
import { Title } from '@/ui/title';

const points = [
  {
    title: 'One place for the work',
    text: 'Tasks have an owner, a due date, subtasks and files. Look at them as a board or as a list, and find any of them by typing a few words.',
  },
  {
    title: 'Always up to date',
    text: 'When someone moves a card or writes a comment, everyone sees it within a second or two. You see who else is looking at a project.',
  },
  {
    title: 'The right people see it',
    text: 'Give a person or a whole team a role in a project. Private projects stay private, and you can make roles of your own.',
  },
  {
    title: 'Nothing gets lost',
    text: 'Every task keeps its history, and every change to members and access is written down for administrators.',
  },
];

export default function LandingPage() {
  return (
    <PublicShell>
      <Title />
      <div className="grid gap-16 pt-10 sm:gap-24 sm:pt-16">
        <section className="grid gap-10">
          <div className="grid max-w-2xl gap-5">
            <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              See what your team is doing, and what comes next
            </h1>
            <p className="max-w-prose text-base text-pretty text-ink-soft">
              Plan projects, share the work and follow it until it is done. Free for small teams, without a
              credit card.
            </p>
            <div className="flex flex-wrap gap-2">
              <ButtonLink look="primary" href="/register">
                Create an account
              </ButtonLink>
              <ButtonLink href="/pricing">See the plans</ButtonLink>
            </div>
          </div>
          <BoardPicture />
        </section>
        <section aria-label="What it does" className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
          {points.map(({ title, text }) => (
            <div key={title} className="grid content-start gap-1.5">
              <h2 className="text-base font-semibold">{title}</h2>
              <p className="max-w-prose text-pretty text-ink-soft">{text}</p>
            </div>
          ))}
        </section>
      </div>
    </PublicShell>
  );
}
