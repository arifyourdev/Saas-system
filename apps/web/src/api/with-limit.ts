/**
 * Gives up after this time. Without a limit, a page whose network went silent would go on loading for minutes, instead
 * of saying so and offering to try again.
 */
export function withLimit(ask: typeof fetch, ms: number): typeof fetch {
  return (input, init) => {
    const limit = AbortSignal.timeout(ms);
    const own = input instanceof Request ? input.signal : init?.signal;
    if (!own) return ask(input, { ...init, signal: limit });
    // Safari before 17.4 cannot combine them, and keeps the one that stops what nobody needs any more.
    return ask(input, { ...init, signal: 'any' in AbortSignal ? AbortSignal.any([own, limit]) : own });
  };
}
