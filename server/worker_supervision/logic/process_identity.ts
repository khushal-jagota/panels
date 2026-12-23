import { RECORD_ROOT_ENV } from '../config.ts';

// Decode only the identity fields. Process arguments and other environment entries stay private.
export function process_identity(
  bytes: Buffer,
  root: string,
  tokens: ReadonlySet<string>,
  legacy: boolean,
  token?: string,
  folder?: string,
) {
  function field(name: string) {
    const prefix = Buffer.from(name + '=');
    for (let cursor = 0; cursor < bytes.length;) {
      const end = bytes.indexOf(0, cursor);
      if (end < 0 || end === cursor) break;
      if (bytes.subarray(cursor, cursor + prefix.length).equals(prefix))
        return bytes.toString('utf8', cursor + prefix.length, end);
      cursor = end + 1;
    }
    return undefined;
  }
  token ??= field('PANELS_WORKER_JOB')?.match(
    /^com\.panels\.worker\.[a-f0-9]{20}\.([a-f0-9]{32})$/,
  )?.[1];
  const matched = token && tokens.has(token);
  if (!legacy && !matched && (field(RECORD_ROOT_ENV) !== root || field('PLAN_ACTOR') !== 'worker'))
    return null;
  const ticket_id =
    field('PLAN_TICKET_ID') ?? folder?.match(/\/tickets\/(t_[a-z0-9]+)\/worktree(?:\/|$)/)?.[1];
  return {
    token,
    ticket_id,
    child_id: field('PLAN_EXECUTOR_CHILD_ID'),
    incarnation: field('PLAN_EXECUTOR_SOURCE_INCARNATION'),
  };
}
