import type { AiRun, Change } from '@saas/contracts';
import { aiFeatures, runErrors } from '@saas/contracts';
import { describe, expect, it } from 'vitest';

import { chosenOf, describeChanges, groupsOf, nameOf } from '@/features/assistant/changes';
import { headingsOf } from '@/features/assistant/headings';
import {
  describeProgress,
  describeRunError,
  describeSteps,
  featureNames,
} from '@/features/assistant/run-text';
import { linkSources, sourceNumber } from '@/features/assistant/sources';
import { readTranscript } from '@/features/assistant/transcript';
import { uuid } from './support.js';

const task = (ref: string, more: object = {}): Change => ({
  ...{ type: 'create_task', ref, title: ref.toUpperCase(), description: '', priority: 'none' },
  ...{ assigneeUserId: null, estimate: null, startDate: null, dueDate: null },
  ...{ milestone: null, parent: null, after: [] },
  ...more,
});
const milestone = (ref: string): Change => ({
  ...{ type: 'create_milestone', ref, name: ref.toUpperCase(), description: '', dueDate: null },
});
const update = (taskId: string): Change => ({
  ...{ type: 'update_task', taskId, version: 1, set: { priority: 'high' }, reason: '' },
});

describe('suggested changes', () => {
  const plan = [
    milestone('beta'),
    task('build', { milestone: { ref: 'beta' }, after: [{ ref: 'design' }, { id: uuid(1) }] }),
    task('paint', { parent: { ref: 'build' } }),
    task('design'),
    task('ship', { milestone: { id: uuid(2) } }),
    task('orphan', { milestone: { id: uuid(3) } }),
    task('polish', { parent: { id: uuid(4) } }),
  ];

  it('lose their links to what was left out, and keep all others', () => {
    const chosen = chosenOf(plan, new Set(['beta', 'design']));
    expect(chosen.map(nameOf)).toEqual(['build', 'paint', 'ship', 'orphan', 'polish']);
    expect(chosen[0]).toMatchObject({ milestone: null, after: [{ id: uuid(1) }] });
    expect(chosen[1]).toMatchObject({ parent: { ref: 'build' } });
    expect(chosen[2]).toMatchObject({ milestone: { id: uuid(2) } });
    expect(chosenOf(plan, new Set(['build']))[1]).toMatchObject({ ref: 'paint', parent: null });
    expect(chosenOf(plan, new Set())).toEqual(plan);
  });

  it('stand under their milestones, and subtasks under their parents, each exactly once', () => {
    const groups = groupsOf(plan, [{ id: uuid(2), name: 'Launch' }]).map((group) => ({
      name: typeof group.milestone === 'object' ? group.milestone?.name : group.milestone,
      tasks: group.tasks.map(({ task: { ref }, isSubtask }) => (isSubtask ? `- ${ref}` : ref)),
    }));
    expect(groups).toEqual([
      { name: 'BETA', tasks: ['build', '- paint'] },
      { name: 'Launch', tasks: ['ship'] },
      // The milestone of the orphan was deleted since.
      { name: undefined, tasks: ['design', 'orphan', '- polish'] },
    ]);
    expect(groupsOf([milestone('empty')], [])).toHaveLength(1);
    expect(groupsOf([update(uuid(1))], [])).toEqual([]);
  });

  it('are counted on the button', () => {
    expect(describeChanges(plan)).toBe('Add 1 milestone and 6 tasks');
    expect(describeChanges([task('a')])).toBe('Add 1 task');
    expect(describeChanges([update(uuid(1)), update(uuid(2))])).toBe('Change 2 tasks');
    expect(describeChanges([task('a'), update(uuid(1))])).toBe('Add 1 task, change 1 task');
  });
});

describe('what a run says about itself', () => {
  const run = (more: Partial<AiRun>) => ({ status: 'running' as const, steps: [], draft: '', ...more });
  const step = (tool: string | null, outcome: 'ok' | 'denied' = 'ok') => ({ tool, outcome });

  it('is what it is doing right now', () => {
    expect(describeProgress(run({ status: 'queued' }))).toBe('Waiting to start');
    expect(describeProgress(run({}))).toBe('Thinking');
    expect(describeProgress(run({ steps: [step(null)] }))).toBe('Looking things up');
    expect(describeProgress(run({ steps: [step(null), step('get_task')] }))).toBe('Thinking');
    expect(describeProgress(run({ draft: 'Two' }))).toBe('Writing');
  });

  it('is what it looked at, once and only if it was allowed to', () => {
    const steps = [null, 'search_tasks', 'search_tasks', 'get_task', null].map((tool) => step(tool));
    expect(describeSteps([...steps, step('project_facts', 'denied')])).toBe(
      'Looked through tasks, read a task',
    );
    expect(describeSteps([step(null)])).toBe('');
    expect(describeSteps([step('paint_fence')])).toContain('does not know yet');
  });

  it('has words for every reason and purpose', () => {
    for (const error of runErrors) expect(describeRunError(error)).toMatch(/\.$/);
    expect(describeRunError('from_the_future')).toBe(describeRunError('internal'));
    for (const feature of aiFeatures) expect(featureNames[feature]).toBeTruthy();
  });
});

describe('sources in an answer', () => {
  const text = (value: string) => ({ type: 'text', value });
  const link = (number: number) => ({
    ...{ type: 'link', url: `#source-${number}`, children: [text(String(number))] },
  });
  const linked = (...children: object[]) => {
    const tree = { type: 'root', children: [{ type: 'paragraph', children }] };
    linkSources(2)(tree as never);
    return tree.children[0]?.children;
  };

  it('are numbers that lead somewhere, if there is such a source', () => {
    expect(linked(text('Five days [2][1], not [3] or [0].'))).toEqual([
      ...[text('Five days '), link(2), link(1), text(', not '), text('[3]'), text(' or '), text('[0]')],
      text('.'),
    ]);
  });
  it('are not looked for in code or in links', () => {
    const code = { type: 'inlineCode', value: 'list[1]' };
    const other = { type: 'link', url: 'https://a.test', children: [text('[1]')] };
    expect(linked(code, other)).toEqual([code, other]);
    expect([sourceNumber('#source-2'), sourceNumber('https://a.test/#source-2')]).toEqual([2, null]);
  });
});

describe('headings in an answer', () => {
  it('begin below the title of the page and leave out no level', () => {
    expect(headingsOf('### Risks\n\ntext\n\n#### One')).toMatchObject({ h3: 'h2', h4: 'h3' });
    expect(headingsOf('# All\n## Part\n#hashtag')).toMatchObject({ h1: 'h2', h2: 'h3', h6: 'h6' });
    expect(headingsOf('No headings')).toMatchObject({ h1: 'h2' });
  });
});

describe('transcripts', () => {
  it('lose their times and keep who said what', () => {
    const vtt = [
      '\uFEFFWEBVTT - Weekly',
      '',
      'NOTE made by a machine',
      'on Monday',
      '',
      '1',
      '00:00:01.000 --> 00:00:03.000',
      '<v Ann Kowalski>We launch in</v>',
      '',
      'cue-2',
      '00:03.500 --> 00:05.000 align:start',
      '<v Ann Kowalski>May.</v>',
      '',
      '00:06.000 --> 00:07.000',
      '<v.loud Ben>Who <i>pays</i>?',
    ].join('\r\n');
    expect(readTranscript('call.VTT', vtt)).toBe('Ann Kowalski: We launch in May.\nBen: Who pays?');
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nWe need 3\n\n2\n00:00:02,000 --> 00:00:04,000\nbanners\n';
    expect(readTranscript('call.srt', srt)).toBe('We need 3 banners');
  });
  it('stay as they are in other files', () => {
    expect(readTranscript('notes.md', '# Notes\r\n\r\n1\r\n00:01 start\r\n')).toBe(
      '# Notes\n\n1\n00:01 start',
    );
  });
});
