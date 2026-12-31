export function copy_environment(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

export function executor_client_settings(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return {
    root: env.REGULAR_STAFF_EXECUTOR_ROOT,
    child_id: env.REGULAR_STAFF_EXECUTOR_CHILD_ID ?? null,
    capability: env.REGULAR_STAFF_EXECUTOR_CAPABILITY ?? null,
  };
}
