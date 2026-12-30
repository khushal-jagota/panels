/** Home routes for scanning and copying MCP connections found on joined computers. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { list_accounts } from './accounts/data.ts';
import type { Accounts } from './accounts/index.ts';
import { service_catalog, service_of_address } from './catalog/index.ts';
import { SIGN_IN_ADDRESSES } from './catalog/sign_in_addresses.ts';
import type { ConnectionCopyInbox } from './copy_inbox.ts';
import type {
  ConnectionCopySecretPayload,
  FoundConnectionItem,
  FoundConnectionView,
  FoundConnectionsResponse,
  UnreadableProgramNotice,
} from './found_contracts.ts';

function required_field(body: unknown, key: string): string {
  const value = is_record(body) && body[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new PlannerError('validation', `Missing ${key}.`);
  }
  return value.trim();
}

function normalize_token(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Match a discovered server name or host to a known Regular Staff catalog service (if any). */
export function match_known_service(
  name: string,
  host: string | null,
): { readonly service: string; readonly name: string } | null {
  const catalog = service_catalog();
  const norm_name = normalize_token(name.replace(/^plugin:[^:]+:/i, ''));

  if (host) {
    const lower_host = host.toLowerCase();
    for (const [service_id, url_str] of Object.entries(SIGN_IN_ADDRESSES)) {
      try {
        if (new URL(url_str).host.toLowerCase() === lower_host) {
          const entry = catalog.services.find((s) => s.service === service_id);
          if (entry) return { service: entry.service, name: entry.name };
        }
      } catch {
        // Ignore malformed catalog address.
      }
    }
    if (
      lower_host === 'api.githubcopilot.com' ||
      lower_host.endsWith('.github.com') ||
      lower_host === 'github.com'
    ) {
      const gh = catalog.services.find((s) => s.service === 'github');
      if (gh) return { service: gh.service, name: gh.name };
    }
  }

  if (norm_name) {
    for (const entry of catalog.services) {
      if (
        normalize_token(entry.service) === norm_name ||
        normalize_token(entry.name) === norm_name ||
        entry.aliases.some((alias) => normalize_token(alias) === norm_name)
      ) {
        return { service: entry.service, name: entry.name };
      }
    }
  }
  return null;
}

export function build_found_view(
  item: FoundConnectionItem,
  machine_id: string,
  computer: string,
  connected_fingerprints: ReadonlySet<string> = new Set(),
): FoundConnectionView {
  const known_service = match_known_service(item.name, item.host);
  const is_github = known_service?.service === 'github';
  const copyable =
    !is_github &&
    item.kind === 'remote' &&
    (item.key_state === 'in_file' ||
      item.key_state === 'in_env' ||
      item.key_state === 'in_address' ||
      item.key_state === 'none');
  const connected = Boolean(
    item.key_hash && connected_fingerprints.has(`mcp-key:${item.key_hash}`),
  );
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
    copyable,
    connected,
    is_github,
  };
}

/** Merge identical remote servers (same host + same key_hash) across programs and computers into one row. */
export function merge_found_views(
  entries: readonly { readonly view: FoundConnectionView; readonly key_hash?: string }[],
): FoundConnectionView[] {
  const by_key = new Map<
    string,
    {
      view: FoundConnectionView;
      programs: string[];
      computers: string[];
      projects: string[];
    }
  >();
  const out: FoundConnectionView[] = [];

  for (const { view, key_hash } of entries) {
    if (!key_hash || view.kind !== 'remote') {
      out.push(view);
      continue;
    }
    const existing = by_key.get(key_hash);
    if (!existing) {
      const bucket = {
        view,
        programs: [...view.programs],
        computers: [...view.computers],
        projects: [...view.projects],
      };
      by_key.set(key_hash, bucket);
      continue;
    }
    for (const p of view.programs) if (!existing.programs.includes(p)) existing.programs.push(p);
    for (const c of view.computers) if (!existing.computers.includes(c)) existing.computers.push(c);
    for (const pr of view.projects) if (!existing.projects.includes(pr)) existing.projects.push(pr);
  }

  const merged_remotes = [...by_key.values()].map(({ view, programs, computers, projects }) => ({
    ...view,
    programs,
    computers,
    projects,
  }));
  return [...merged_remotes, ...out];
}

export function found_connection_routes(options: {
  readonly executor: Pick<HomeExecutorRegistry, 'ask_discovery'> | null | undefined;
  readonly connections:
    { readonly accounts: Pick<Accounts, 'connect_with_fields'> } | null | undefined;
  readonly copy_inbox: ConnectionCopyInbox;
}): FastifyPluginAsync<AreaServices> {
  const { executor, connections, copy_inbox } = options;

  return async (app, { database, identity }) => {
    app.addHook('preHandler', async (request) => {
      if (identity(request).principal.kind !== 'owner') {
        throw new PlannerError(
          'agent_forbidden',
          'Only the User in Settings can read or copy connections from computers.',
        );
      }
    });

    app.get<{ Querystring: { machine_id?: string; setup?: string } }>(
      '/connections/found',
      async (request): Promise<FoundConnectionsResponse> => {
        const include_runtime_tools = request.query.setup !== '1';
        // Short read: Only registered machine identities and active account fingerprints are needed.
        const { machines, connected_fingerprints } = database.read((sql) => ({
          machines: list_machines(sql).filter(
            (machine) =>
              !request.query.machine_id || machine.machine_id === request.query.machine_id,
          ),
          connected_fingerprints: new Set(
            list_accounts(sql)
              .filter((row) => row.state === 'active' && row.provider_account_id !== null)
              .map((row) => row.provider_account_id!),
          ),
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

        const raw_entries: { view: FoundConnectionView; key_hash?: string }[] = [];
        const away: string[] = [];
        const unreadable: UnreadableProgramNotice[] = [];
        const account_notices: Record<string, string> = {};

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
          for (const raw of result.connections) {
            const view = build_found_view(
              raw,
              machine.machine_id,
              machine.name,
              connected_fingerprints,
            );
            raw_entries.push({ view, key_hash: raw.key_hash });
            if (view.kind === 'account_tool' && view.account && view.known_service) {
              account_notices[view.known_service.service] = view.account;
            }
          }
        }

        const items = merge_found_views(raw_entries);
        return { items, away, unreadable, account_notices };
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

      const safe_origin = new URL(payload.endpoint).origin + '/';
      const service = service_of_address(safe_origin);
      const mcp_headers = payload.headers.map(({ name, prefix }) => ({ name, prefix }));
      const fields = Object.fromEntries(payload.headers.map(({ name, value }) => [name, value]));
      const person = payload.key_hash ? `mcp-key:${payload.key_hash}` : undefined;

      try {
        return await connections.accounts.connect_with_fields({
          service,
          account_id: null,
          mcp_address: payload.endpoint_has_secret ? safe_origin : payload.endpoint,
          auth_type: 'custom_credential',
          fields,
          mcp_headers,
          ...(payload.endpoint_has_secret ? { mcp_sealed_endpoint: payload.endpoint } : {}),
          ...(payload.no_auth ? { mcp_no_auth: true } : {}),
          ...(person ? { person } : {}),
          service_name: known?.name ?? payload.host,
        });
      } catch (error) {
        if (error instanceof PlannerError) {
          const msg = error.message;
          if (/public address|ENOTFOUND|ECONNREFUSED|EHOSTUNREACH/i.test(msg)) {
            throw new PlannerError('validation', `Only ${machine.name} can reach it.`);
          }
          // A server with no key in the file that refuses no-auth needs a sign-in.
          if (payload.no_auth) {
            throw new PlannerError('validation', 'This server needs a sign-in.', {
              code: 'needs_sign_in',
              ...(payload.endpoint_has_secret ? {} : { mcp_address: payload.endpoint }),
            });
          }
          if (/did not answer/i.test(msg)) {
            throw new PlannerError('validation', `Only ${machine.name} can reach it.`);
          }
          throw error;
        }
        throw new PlannerError('validation', `Only ${machine.name} can reach it.`);
      }
    });
  };
}
