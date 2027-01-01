/**
 * Sends one version to a registry: its three images, and then the release, one more image that names them by their
 * content and brings what a server needs to start them (Dockerfile in this folder). Prints the release, to be signed.
 *
 *   node infra/server/publish.ts ghcr.io/owner/repository VERSION
 *
 * Takes the images saas-core, saas-web and saas-ai with the version as their tag from this computer. Needs no packages.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const docker = (...args: string[]): string =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/** Returns the digest, which names the content. */
export function push(image: string, target: string): string {
  docker('tag', image, target);
  // From the answer of the registry. What the local list shows can be something else.
  const digest = /digest: (sha256:[0-9a-f]{64})/.exec(docker('push', target))?.[1];
  if (!digest) throw new Error(`The registry did not say what it received as ${target}`);
  return digest;
}

/** `seenAs`: what servers call the registry, if that is not the name it has here. */
export function publish(registry: string, version: string, seenAs = registry): string {
  const send = (name: string): string =>
    `${seenAs}/${name}@${push(`saas-${name}:${version}`, `${registry}/${name}:${version}`)}`;
  const images = { CORE_IMAGE: send('core'), WEB_IMAGE: send('web'), AI_IMAGE: send('ai') };
  const settings = Object.entries({ VERSION: version, ...images }).flatMap(([name, value]) => [
    '--build-arg',
    `${name}=${value}`,
  ]);
  const root = join(import.meta.dirname, '../..');
  const file = join(root, 'infra/server/Dockerfile');
  docker('build', '--quiet', '--file', file, ...settings, '--tag', `saas-release:${version}`, root);
  return send('release');
}

if (import.meta.main) {
  const [registry, version = ''] = process.argv.slice(2);
  if (!registry || !/^[0-9a-f]{40}$/.test(version)) {
    console.error('Use: node infra/server/publish.ts REGISTRY COMMIT');
    process.exit(2);
  }
  console.log(publish(registry, version));
}
