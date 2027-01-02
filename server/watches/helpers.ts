/** What a watching script can call. This runs in the child process and gets no login and no key. */
import { ScriptFailure } from '../script_runner/child_contracts.ts';
import type { ChildHelpers, ChildKit } from '../script_runner/child_contracts.ts';
import { script_fault } from '../script_runner/contracts.ts';
import { parse_runtime_json, stringify_runtime_json } from '../script_runner/json.ts';
import { is_record } from '../core/records.ts';
import { FAULT_CHARACTERS, MEMORY_BYTES, NOTE_CHARACTERS } from './configuration.ts';
import type { LookContext } from './contracts.ts';

function wrong_use(message: string): ScriptFailure {
  return new ScriptFailure(script_fault('invalid_use', { response_body: message }), message);
}
export default function watch_helpers({ context, call }: ChildKit): ChildHelpers {
  const given = context as LookContext;
  const notes: string[] = [];
  let finished = false;
  let ticket: Record<string, unknown> | null = null;
  /** The script can catch a fault and read its `code` and `message`. */
  async function ask(operation: string, values: Record<string, unknown>): Promise<unknown> {
    try {
      return await call(operation, values);
    } catch (error) {
      if (error instanceof ScriptFailure) {
        error.message = error.detail.response_body ?? error.detail.code;
        Object.assign(error, { code: error.detail.code, status: error.detail.http_status });
      }
      throw error;
    }
  }
  const helpers = {
    memory: parse_runtime_json(given.memory),
    last_ticket: given.last_ticket,
    service_of: (name: string) => {
      if (!given.services || !Object.hasOwn(given.services, name))
        throw wrong_use('Choose a connected job.');
      return given.services[name];
    },
    read: (account: string, tool: string, input: Record<string, unknown> = {}) =>
      ask('read', { account, tool, input }),
    idle_agents: (options: { minutes: number }) =>
      ask('idle_agents', { minutes: options?.minutes }),
    finish() {
      finished = true;
    },
    ask_agent: (question: Record<string, unknown>) => ask('ask_agent', { ...question }),
    async wake(note: string) {
      if (typeof note !== 'string' || !note.trim())
        throw wrong_use('Give wake() a note with text.');
      if ([...notes, note].join('\n\n').length > NOTE_CHARACTERS)
        throw wrong_use(`The notes of one look can have ${NOTE_CHARACTERS} characters.`);
      notes.push(note.trim());
    },
    async start_ticket(fields: Record<string, unknown>) {
      if (!given.can_start_tickets)
        throw wrong_use('Only a script of a Manager or The Boss can start a Ticket.');
      if (!is_record(fields))
        throw wrong_use('Give start_ticket() the same fields as `staff ticket create`.');
      if (ticket) throw wrong_use('One look can start one Ticket.');
      ticket = structuredClone(fields);
    },
  };
  return {
    helpers,
    explain(error, detail) {
      if (error instanceof ScriptFailure) return;
      detail.response_body = (error instanceof Error ? error.message : String(error)).slice(
        0,
        FAULT_CHARACTERS,
      );
    },
    returned(value) {
      let memory: string | null = null;
      if (value !== undefined) {
        if (!is_record(value))
          throw wrong_use('Return the new memory as an object, or return nothing.');
        memory = stringify_runtime_json(value);
        if (Buffer.byteLength(memory) > MEMORY_BYTES)
          throw wrong_use(`The memory can have ${MEMORY_BYTES / 1024} KB.`);
      }
      return { memory, notes, ticket, finished };
    },
  };
}
