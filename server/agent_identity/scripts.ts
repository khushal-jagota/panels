import { randomBytes } from 'node:crypto';
import type { Database } from '../core/database/contracts.ts';
import { legacyActor, type Principal } from '../core/contracts.ts';

// A conversation has one launch token. A script can overlap that launch and other scripts.
export interface ScriptAgent {
  home: Database;
  principal: Principal;
}
export const SCRIPT_HOME = Symbol('script home');
const running = new Map<string, ScriptAgent>();

export function script_agent(home: Database | undefined, token: string): Principal | undefined {
  const run = running.get(token);
  return run && run.home === home ? run.principal : undefined;
}

export function start_script_identity(run: ScriptAgent) {
  const agent = run.principal;
  const token = randomBytes(32).toString('base64url');
  running.set(token, run);
  return {
    environment: {
      REGULAR_STAFF_LAUNCH_TOKEN: token,
      REGULAR_STAFF_ACTOR: legacyActor(agent),
      ...(agent.kind === 'ticket' && { REGULAR_STAFF_TICKET_ID: agent.id }),
      ...(agent.kind === 'manager' && { REGULAR_STAFF_MANAGER_ID: agent.id }),
    },
    close: () => running.delete(token),
  };
}
