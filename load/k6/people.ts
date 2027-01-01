import { SharedArray } from 'k6/data';

export interface Person {
  userId: string;
  email: string;
  orgId: string;
  plan: 'free' | 'pro' | 'enterprise';
  projectId: string;
  /** Backlog, to do, in progress, done. */
  statuses: string[];
  tasks: string[];
  token: string;
}
const file = '../.data/people.json';
export const people = new SharedArray<Person>(
  'people',
  () => (JSON.parse(open(file)) as { people: Person[] }).people,
);
export const password = new SharedArray<string>('password', () => [
  (JSON.parse(open(file)) as { password: string }).password,
])[0];

export const any = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;
/** Not Math.random() on the list itself: that would copy all of it. */
export const somebody = (): Person => people[Math.floor(Math.random() * people.length)] as Person;
/** Each person has an address of their own, as behind a CDN. Otherwise the limit for one address would stop the test. */
export const addressOf = ({ userId }: Person): string => {
  const part = (at: number) => parseInt(userId.slice(at, at + 2), 16);
  return `10.${part(24)}.${part(26)}.${part(28)}`;
};
export const base = __ENV['BASE'] ?? 'http://load-balancer';
