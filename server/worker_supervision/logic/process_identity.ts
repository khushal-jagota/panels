import { RECORD_ROOT_ENV } from '../config.ts';

export function agent_key(
  actor: string | undefined,
  manager: string | undefined,
  conversation: string | undefined,
) {
  if (actor === 'chief') return 'chief';
  if (actor === 'manager') return manager ? 'manager:' + manager : 'conversation:' + conversation;
  if (actor === 'reviewer' || actor === 'subagent') return 'conversation:' + conversation;
  return undefined;
}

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
  const local_group = token !== undefined;
  token ??= field('PANELS_WORKER_JOB')?.match(
    /^com\.panels\.worker\.[a-f0-9]{20}\.([a-f0-9]{32})$/,
  )?.[1];
  const actor = field('PLAN_ACTOR');
  const agent = agent_key(actor, field('PLAN_MANAGER_ID'), field('PLAN_CONVERSATION_ID'));
  if (
    !legacy &&
    !local_group &&
    !(token && tokens.has(token)) &&
    (field(RECORD_ROOT_ENV) !== root || (!agent && actor !== 'worker'))
  )
    return null;
  const ticket_id = agent
    ? undefined
    : field('PLAN_TICKET_ID') ||
      folder?.replace(/ \(deleted\)$/, '').match(/\/tickets\/(t_[a-z0-9]+)(?:\/|$)/)?.[1];
  return {
    token,
    agent_key: agent,
    ticket_id,
    child_id: field('REGULAR_STAFF_EXECUTOR_CHILD_ID'),
    incarnation: field('PLAN_EXECUTOR_SOURCE_INCARNATION'),
  };
}
