/** `pnpm load up`, `pnpm load work RATE=600 FOR=1m`, `pnpm load down`. See docs/performance/README.md. */
import { down, signIn, up } from './environment.ts';
import { fail, failures } from './failures.ts';
import { live } from './live.ts';
import { measure } from './measure.ts';
import { comparePlans } from './plans.ts';
import { profile } from './profile.ts';

const [command = '', ...rest] = process.argv.slice(2);

if (command === 'up') await up(rest[0] === 'small' ? 'small' : 'full');
else if (command === 'down') await down();
else if (command === 'sign-in') await signIn();
else if (command === 'fail') {
  for (const name of rest.length > 0 ? rest : Object.keys(failures)) {
    if (!(await fail(name))) process.exitCode = 1;
  }
} else if (command === 'live') {
  if (!(await live(Number(rest[0] ?? 2600), Number(rest[1] ?? 60)))) process.exitCode = 1;
} else if (command === 'profile') await profile(Number(rest[0] ?? 100));
else if (command === 'plans') await comparePlans();
else if (command === 'work') process.exitCode = await measure('work', rest);
else {
  console.error(
    'Use: up [small] | sign-in | work [NAME=value …] | live [pages] [seconds] | profile [rate] | plans | fail [name …] | down',
  );
  process.exitCode = 2;
}
