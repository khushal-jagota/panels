/** Copy defined values from an explicit environment source. */
export function copy_environment(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** Socket routing and child authority are explicit inputs of the Mac CLI. */
export function executor_client_settings(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return {
    root: env.PLAN_EXECUTOR_ROOT,
    child_id: env.PLAN_EXECUTOR_CHILD_ID ?? null,
    capability: env.PLAN_EXECUTOR_CAPABILITY ?? null,
  };
}
