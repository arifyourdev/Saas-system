import { createHash } from 'node:crypto';

import { hash, verify } from '@node-rs/argon2';
import { Inject, Injectable } from '@nestjs/common';

import { AppError } from '../../../platform/errors/app-error.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';

/** OWASP's recommended minimum for Argon2id: 19 MB and two passes. Argon2id is the library's default. */
const options = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

@Injectable()
export class Passwords {
  /** Checked when there is no account, so both answers take equally long. */
  readonly #decoy = hash('no account has this password', options);

  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  hash(password: string): Promise<string> {
    return hash(password, options);
  }

  async matches(password: string, stored: string | null | undefined): Promise<boolean> {
    const correct = await verify(stored ?? (await this.#decoy), password);
    return correct && stored != null;
  }

  /** True when a hash was made with older settings and should be replaced at the next sign-in. */
  isOutdated(stored: string): boolean {
    return !stored.includes(`$m=${options.memoryCost},t=${options.timeCost},p=${options.parallelism}$`);
  }

  /**
   * Refuses passwords from known leaks. Only the first five characters of a SHA-1 hash leave the server,
   * which match hundreds of passwords. If the service does not answer, the password is accepted.
   */
  async refuseIfLeaked(password: string): Promise<void> {
    const digest = createHash('sha1').update(password).digest('hex').toUpperCase();
    let body: string;
    try {
      const response = await fetch(`https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`, {
        headers: { 'add-padding': 'true' },
        signal: AbortSignal.timeout(1_500),
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      body = await response.text();
    } catch (err) {
      this.logger.warn({ err }, 'leaked password check unavailable');
      return;
    }
    const found = body.split('\n').some((line) => {
      const [suffix, count] = line.trim().split(':');
      return suffix === digest.slice(5) && Number(count) > 0; // padding lines have a count of 0
    });
    if (found) {
      throw new AppError('validation_failed', undefined, [
        { path: 'password', message: 'This password has appeared in a data leak. Choose another one.' },
      ]);
    }
  }
}
