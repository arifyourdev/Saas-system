'use client';

import { useMutation, useQueryClient, type QueryKey, type UseMutationResult } from '@tanstack/react-query';

import { useServices } from '@/services';
import type { Api } from './client';
import { describeError, isProblem } from './problem';

interface Action<Input, Result> {
  run: (api: Api, input: Input) => Promise<Result>;
  /** What to read again afterwards. */
  stale?: QueryKey[] | ((result: Result, input: Input) => QueryKey[]);
  /** Told to the person, when the page itself does not already show that it worked. */
  done?: string | ((result: Result, input: Input) => string);
  onDone?: (result: Result, input: Input) => void;
  /** For forms, which show what went wrong themselves. */
  quiet?: boolean;
}

/** Everything that changes something goes through here, so that no failure stays unseen. */
export function useAction<Input = void, Result = unknown>({
  run,
  stale = [],
  done,
  onDone,
  quiet = false,
}: Action<Input, Result>): UseMutationResult<Result, Error, Input> {
  const { api, toasts } = useServices();
  const queryClient = useQueryClient();
  const readAgain = (queryKeys: QueryKey[]) =>
    Promise.all(queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  return useMutation({
    mutationFn: (input: Input) => run(api, input),
    onSuccess: (result, input) => {
      void readAgain(typeof stale === 'function' ? stale(result, input) : stale);
      if (done !== undefined) toasts.good(typeof done === 'function' ? done(result, input) : done);
      onDone?.(result, input);
    },
    onError: (error) => {
      // What is on the screen is out of date, or was never true.
      if (isProblem(error, 'version_conflict', 'not_found', 'forbidden') && typeof stale !== 'function') {
        void readAgain(stale);
      }
      if (!quiet) toasts.bad(describeError(error));
    },
  });
}
