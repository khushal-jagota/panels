type QueryResultForGate = {
  readonly data: unknown;
  readonly error: unknown;
  readonly isFetching: boolean;
};

// Read every result first: a short-circuit like a.isFetching || b.isFetching stops the screen
// waking for later reads.
export function resourceStateForQueries(
  ...results: readonly QueryResultForGate[]
): { error: unknown; loading: boolean; hasData: boolean } {
  const errors = results.map((result) => result.error);
  const fetching = results.map((result) => result.isFetching);
  const answered = results.map((result) => result.data !== undefined);
  return {
    error: errors.find((error) => error != null),
    loading: fetching.some((value) => value),
    hasData: answered.every((value) => value)
  };
}
