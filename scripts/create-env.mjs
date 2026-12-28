// Creates .env from .env.example with keys generated on this computer, or adds what an existing .env lacks.
// Values already in .env are never changed.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const generators = {
  APP_SECRET_KEYS: () => `local1:${randomBytes(32).toString('base64')}`,
  AUTH_SIGNING_KEYS: () =>
    `local1:${generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`,
  AI_SERVICE_SECRETS: () => randomBytes(32).toString('base64'),
};
const nameOf = (line) => /^([A-Z_]+)=/.exec(line)?.[1];

const example = readFileSync('.env.example', 'utf8').trimEnd().split('\n');
const current = existsSync('.env') ? readFileSync('.env', 'utf8').trimEnd() : null;
const known = new Set(current?.split('\n').map(nameOf));
const filled = example.map((line) => {
  const generate = generators[nameOf(line)];
  return generate ? `${nameOf(line)}=${generate()}` : line;
});

if (current === null) {
  writeFileSync('.env', `${filled.join('\n')}\n`, { mode: 0o600 });
  console.log('Created .env');
} else {
  const missing = filled.filter((line) => nameOf(line) && !known.has(nameOf(line)));
  if (missing.length > 0) writeFileSync('.env', `${[current, ...missing].join('\n')}\n`);
  console.log(missing.length > 0 ? `Added to .env: ${missing.map(nameOf).join(', ')}` : '.env is complete');
}
