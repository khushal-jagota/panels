/** Home routes for scanning and copying MCP connections found on joined computers. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { list_accounts } from './accounts/data.ts';
import { copied_marks } from './accounts/logic/account_identity.ts';
import type { Accounts } from './accounts/index.ts';
import { service_of_address } from './catalog/index.ts';
import { SIGN_IN_ADDRESSES } from './catalog/sign_in_addresses.ts';
import type { ConnectionCopyInbox } from './copy_inbox.ts';
import type { FoundMarks } from './found_marks.ts';
import { old_copy_accounts, old_copy_views } from './old_copies.ts';
import { account_of, found_mark, is_copyable, match_known_service } from './service_match.ts';
import type { SavedAccount } from './service_match.ts';
import type {
  AccountNotice,
  ConnectionCopySecretPayload,
  FoundConnectionItem,
  FoundConnectionView,
  FoundConnectionsResponse,
  UnreadableProgramNotice,
  WaitingReadNotice,
} from './found_contracts.ts';

function required_field(body: unknown, key: string): string {
  const value = is_record(body) && body[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new PlannerError('validation', `Missing ${key}.`);
  }
  return value.trim();
}

function build_found_view(
  item: FoundConnectionItem,
  machine_id: string,
  computer: string,
  accounts: readonly SavedAccount[] = [],
): FoundConnectionView {
  const known_service = match_known_service(item.name, item.host);
  return {
    id: item.id,
    machine_id,
    computer,
    computers: [computer],
    name: item.name,
    program: item.program,
    programs: [item.program],
    host: item.host,
    kind: item.kind,
    key_state: item.key_state,
    revision: item.revision,
    projects: item.projects ?? [],
    account: item.account ?? null,
    known_service,
    copyable: is_copyable(item),
    connected: account_of(item, machine_id, accounts) !== undefined,
    is_github: known_service?.service === 'github',
  };
}

/** One row for the same server with the same key, also from another program or computer. */
function merge_found_views(
  entries: readonly { readonly view: FoundConnectionView; readonly mark: string | null }[],
): FoundConnectionView[] {
  const rows = new Map<string, FoundConnectionView>();
  for (const { view, mark } of entries) {
    const key = mark ?? `${view.machine_id}:${view.id}`;
    const row = rows.get(key);
    if (!row) {
      rows.set(key, view);
      continue;
    }
    const joined = (one: readonly string[], other: readonly string[]) => [
      ...new Set([...one, ...other]),
    ];
    rows.set(key, {
      ...row,
      programs: joined(row.programs, view.programs),
      computers: joined(row.computers, view.computers),
      // An empty list means that it works in every folder of one of them.
      projects:
        row.projects.length && view.projects.length ? joined(row.projects, view.projects) : [],
    });
  }
  return [...rows.values()];
}

export function found_connection_routes(options: {
  readonly executor: Pick<HomeExecutorRegistry, 'ask_discovery'> | null | undefined;
  readonly connections: { readonly accounts: Pick<Accounts, 'connect_copied'> } | null | undefined;
  readonly copy_inbox: ConnectionCopyInbox;
  readonly marks: FoundMarks;
}): FastifyPluginAsync<AreaServices> {
  const { executor, connections, copy_inbox, marks } = options;

  return async (app, { database, identity }) => {
    app.addHook('preHandler', async (request) => {
      require_user_rights(
        { identity },
        request,
        'Only the User or The Boss can read or copy connections from computers.',
      );
    });

    app.get<{ Querystring: { machine_id?: string; setup?: string } }>(
      '/connections/found',
      async (request): Promise<FoundConnectionsResponse> => {
        const include_runtime_tools = request.query.setup !== '1';
        // Short read: Only registered machine identities and active account fingerprints are needed.
        const { machines, accounts, old_accounts } = database.read((sql) => ({
          old_accounts: old_copy_accounts(sql),
          machines: list_machines(sql).filter(
            (machine) =>
              !request.query.machine_id || machine.machine_id === request.query.machine_id,
          ),
          accounts: list_accounts(sql)
            .filter((row) => row.state === 'active')
            .map((row) => ({
              service: row.service,
              copied_from: copied_marks(row.provider_account_id),
            })),
        }));

        const results = await Promise.all(
          machines.map(async ({ machine_id }) => {
            try {
              return await executor?.ask_discovery(
                machine_id,
                { operation: 'list_connections', include_runtime_tools },
                10,
              );
            } catch {
              return null;
            }
          }),
        );

        const found: { machine_id: string; item: FoundConnectionItem }[] = [];
        const raw_entries: { view: FoundConnectionView; mark: string | null }[] = [];
        const away: string[] = [];
        const unreadable: UnreadableProgramNotice[] = [];
        const waiting: WaitingReadNotice[] = [];
        const account_notices: Record<string, AccountNotice> = {};

        for (let i = 0; i < machines.length; i++) {
          const machine = machines[i]!;
          const result = results[i];
          if (!result?.connections) {
            away.push(machine.name);
            continue;
          }
          for (const program of result.unreadable_programs ?? []) {
            unreadable.push({ program, computer: machine.name });
          }
          if (result.waiting_program)
            waiting.push({
              program: result.waiting_program,
              folder: result.waiting_folder ?? null,
              computer: machine.name,
            });
          marks.remember(machine.machine_id, result.connections);
          for (const raw of result.connections) {
            found.push({ machine_id: machine.machine_id, item: raw });
            // Its row stands under the program that owns the file.
            if (raw.borrowed) continue;
            const view = build_found_view(raw, machine.machine_id, machine.name, accounts);
            raw_entries.push({
              view,
              mark:
                found_mark(raw, machine.machine_id) ??
                (raw.kind === 'local' ? `${machine.machine_id}/local/${raw.name}` : null),
            });
            if (view.kind === 'account_tool' && view.account && view.known_service) {
              const { service } = view.known_service;
              const notice = { account: view.account, program: raw.program };
              account_notices[service] = notice;
              // A copied connection stands under its address and not under the name of the service.
              const address = SIGN_IN_ADDRESSES[service];
              if (address) account_notices[service_of_address(address)] = notice;
            }
          }
        }

        // The tools of an account stand first, because most people know those best.
        const items = merge_found_views(raw_entries).sort(
          (one, other) =>
            Number(other.kind === 'account_tool') - Number(one.kind === 'account_tool'),
        );
        const old_copies = old_copy_views(found, old_accounts);
        return { items, away, unreadable, waiting, account_notices, old_copies };
      },
    );

    app.post('/connections/found/copy', async (request) => {
      if (!connections) {
        throw new PlannerError('unavailable', 'Connections are not available right now.');
      }
      const machine_id = required_field(request.body, 'machine_id');
      const id = required_field(request.body, 'id');
      const revision = required_field(request.body, 'revision');

      // Short read: Only the name and identity of the target machine are needed.
      const machine = database.read(list_machines).find((m) => m.machine_id === machine_id);
      if (!machine) throw new PlannerError('not_found', 'This computer is no longer available.');

      const slot = copy_inbox.open(machine_id, id, revision, 20_000);
      let payload: ConnectionCopySecretPayload;
      try {
        const result = await executor?.ask_discovery(
          machine_id,
          { operation: 'copy_connection', id, revision, copy_token: slot.token },
          15,
        );
        if (!result) {
          slot.cancel();
          throw new PlannerError('unavailable', `${machine.name} did not answer. Try again.`);
        }
        if (result.error) {
          slot.cancel();
          throw new PlannerError('validation', result.error, {
            ...(result.error_code ? { code: result.error_code } : {}),
            ...(result.mcp_address ? { mcp_address: result.mcp_address } : {}),
            ...(result.header_name ? { header_name: result.header_name } : {}),
          });
        }
        payload = await slot.wait;
      } catch (error) {
        slot.cancel();
        if (error instanceof PlannerError) throw error;
        throw new PlannerError('unavailable', 'Try again.');
      }

      const known = match_known_service(payload.name, payload.host);
      if (known?.service === 'github') {
        throw new PlannerError(
          'validation',
          'Use the GitHub sign-in in Connections instead of copying a key from a file.',
        );
      }

      const origin = new URL(payload.endpoint).origin + '/';
      const only_there = new PlannerError('validation', `Only ${machine.name} can reach it.`);
      let service: string;
      try {
        service = service_of_address(origin);
      } catch {
        throw only_there;
      }
      try {
        return await connections.accounts.connect_copied({
          service,
          account_id: null,
          mcp_address: payload.endpoint_has_secret ? origin : payload.endpoint,
          auth_type: 'custom_credential',
          fields: Object.fromEntries(payload.headers.map(({ name, value }) => [name, value])),
          mcp_headers: payload.headers.map(({ name, prefix }) => ({ name, prefix })),
          ...(payload.endpoint_has_secret ? { mcp_sealed_endpoint: payload.endpoint } : {}),
          service_name: known?.name ?? payload.host,
          key_mark: payload.key_hash,
          found_marks:
            payload.found_hash === payload.key_hash ? [] : [`${machine_id}/${payload.found_hash}`],
        });
      } catch (error) {
        if (!(error instanceof PlannerError)) throw error;
        const { mcp_answer } = error.detail;
        if (mcp_answer === 'not_reached') throw only_there;
        if (mcp_answer === 'login_refused' && !payload.headers.length)
          throw new PlannerError('validation', 'This server asks for a sign-in.', {
            code: 'needs_sign_in',
            // The browser gets an address only if it can hold no key.
            ...(payload.endpoint_has_secret ? {} : { mcp_address: payload.endpoint }),
          });
        if (mcp_answer === 'login_refused')
          throw new PlannerError('validation', `${payload.host} did not accept this key.`);
        if (mcp_answer)
          throw new PlannerError('validation', `${payload.host} refused the connection.`);
        throw error;
      }
    });
  };
}
