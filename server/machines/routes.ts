/** Machine settings and one-time credential grants use the ordinary owner boundary. */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { JsonNumber } from '../core/http/numeric_json.ts';
import { now_ms } from '../executor/clock.ts';
import { ticket_is_archived } from '../managers/supervisors.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { works_alone } from '../connections/copies.ts';
import { validate_server_address } from '../server_link/logic.ts';
import { join_command, require_released_revision } from '../installation/join_command.ts';
import { machine_is_present } from '../tickets/locale_configuration.ts';
import { add_work_attention } from '../work_attention.ts';
import { server_address_command } from './address_command.ts';
import { work_move_runtime } from '../work_moves/operations.ts';
import type { MachineView, RemovedMachineWithWork } from './contracts.ts';
import {
  MachineRemovals,
  machine_joined,
  logins_ended,
  removal_problems,
  removed_machines_with_work,
} from './removal.ts';
import { edit_machine, list_machines } from './data.ts';
import {
  home_address_settings,
  refuse_page,
  restart_after,
  restart_paths,
  write_home_address,
} from './home_sharing.ts';
import { register_machine, replace_credential } from './executor_credentials.ts';

async function machine_views(
  services: AreaServices,
): Promise<{ machines: MachineView[]; removed_with_work: RemovedMachineWithWork[] }> {
  const { problems, records, present, joined, alone, tickets, platforms, removed_with_work } =
    services.database.read((sql) => {
      const records = list_machines(sql);
      const present = new Set(
        records
          .filter((machine) => machine_is_present(sql, now_ms(), machine.machine_id))
          .map((machine) => machine.machine_id),
      );
      // Both counts concern live work, so done, backlogged and archived Tickets are left out and their cost
      // does not grow with finished work. `stage<'done' OR stage>'done'` lets SQLite use the stage
      // index and skip the done rows, and CROSS JOIN keeps the Tickets as the outer loop.
      const tickets = sql.all<Record<string, unknown>>(
        "SELECT t.id,t.machine_id,json_extract(n.value,'$.ticket_status') AS ticket_status FROM tickets t CROSS JOIN navigation_records n ON n.kind='ticket' AND n.id=t.id " +
          `WHERE (t.stage<'done' OR t.stage>'done') AND t.is_backlogged=0 AND NOT ${ticket_is_archived('t')}`,
      );
      const platforms = new Map(
        sql
          .all<{ machine_id: string; platform: string }>(
            'SELECT machine_id,platform FROM machine_executor_credentials',
          )
          .map((row) => [row.machine_id, row.platform]),
      );
      const joined = new Set(
        records.map(({ machine_id }) => machine_id).filter((id) => machine_joined(sql, id)),
      );
      const alone = new Map(
        records
          .filter(({ machine_id }) => !present.has(machine_id))
          .map(({ machine_id }) => [
            machine_id,
            works_alone(
              sql,
              machine_id,
              read_presence(sql, machine_id)?.last_contact_at_ms ?? null,
              now_ms(),
            ),
          ]),
      );
      return {
        problems: removal_problems(sql),
        records,
        present,
        joined,
        alone,
        tickets,
        platforms,
        removed_with_work: removed_machines_with_work(sql),
      };
    });
  await add_work_attention(services.database, tickets);
  const by_destination = new Map<string, Record<string, unknown>[]>();
  for (const ticket of tickets) {
    const machine_id = String(ticket.machine_id);
    const rows = by_destination.get(machine_id) ?? [];
    rows.push(ticket);
    by_destination.set(machine_id, rows);
  }
  const home_address = services.config.trusted_ingress_canonical_origin;
  return {
    removed_with_work,
    machines: records.map((machine) => {
      const platform = platforms.get(machine.machine_id);
      const available = present.has(machine.machine_id);
      const rows = by_destination.get(machine.machine_id) ?? [];
      // A Worker that is setting up already holds the machine.
      const running = rows.filter(
        (row) => row.agent_state === 'working' || row.agent_state === 'setting_up',
      ).length;
      return {
        ...machine,
        joined: machine.is_home || joined.has(machine.machine_id),
        removal_problem: problems.get(machine.machine_id) ?? null,
        available,
        running_workers: available ? running : null,
        waiting_tickets: available ? 0 : rows.filter((row) => row.group === 'agent').length,
        server_address_command:
          !available &&
          !machine.is_home &&
          joined.has(machine.machine_id) &&
          platform &&
          home_address
            ? server_address_command(platform, home_address)
            : null,
        works_alone: alone.get(machine.machine_id) ?? null,
      };
    }),
  };
}

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/machines', () => machine_views(services));
  let removals: MachineRemovals | undefined;
  const machine_removals = () => {
    if (!services.conversationSystem || !app.executor_registry)
      throw new PlannerError('validation', 'Machine work is unavailable.');
    return (removals ??= new MachineRemovals({
      database: services.database,
      system: services.conversationSystem,
      registry: app.executor_registry,
      now: () => services.clock.nowUnix(),
    }));
  };
  /** No agent removes a machine, also not The Boss's. */
  const require_person = (request: FastifyRequest) => {
    if (services.identity(request).principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only a person can remove a machine.');
  };
  type MachineParams = { Params: { machine_id: string } };
  app.get<MachineParams>('/machines/:machine_id/removal', (request) => ({
    machine: machine_removals().view(request.params.machine_id),
  }));
  /* The machine can need minutes to look for work that only it has. The page reads the result. */
  app.post<MachineParams>('/machines/:machine_id/remove', async (request, reply) => {
    require_person(request);
    await machine_removals().remove(request.params.machine_id);
    return reply.code(202).send({ accepted: true });
  });
  app.post<MachineParams>('/machines/:machine_id/gone', async (request) => {
    require_person(request);
    const body = request.body;
    if (
      !is_record(body) ||
      Object.keys(body).some((key) => key !== 'destination_machine_id') ||
      !(typeof body.destination_machine_id === 'string' || body.destination_machine_id === null)
    )
      throw new PlannerError('validation', 'Choose a machine for the work.');
    const runtime = work_move_runtime(services.database);
    runtime.assert_open();
    const operation = await machine_removals().gone(
      request.params.machine_id,
      body.destination_machine_id,
    );
    if (operation !== null)
      runtime.submit(
        {
          database: services.database,
          system: services.conversationSystem!,
          registry: app.executor_registry!,
          now: () => services.clock.nowUnix(),
          principal: services.identity(request).principal,
          left_removed_machine: true,
        },
        operation,
      );
    return { operation };
  });
  app.post<MachineParams>('/machines/:machine_id/logins-ended', (request) => {
    require_person(request);
    services.database.write((tx) => logins_ended(tx, request.params.machine_id));
    return { ended: true };
  });
  /* The address other devices use to reach this home: its Tailscale Serve origin, or null when
     the home has none. "Add iPhone" puts it in the code that the iPhone scans. */
  app.get('/machines/home-address', () => ({
    home_address: services.config.trusted_ingress_canonical_origin,
  }));
  /* The Mac app sets the address of a home on the same Mac, with the login from Tailscale. The
     home keeps the settings in its config file and restarts through its supervisor to use them.
     The answer goes out before the restart. These settings decide who the owner is, so no page
     can send them: an artifact runs at this server's own origin with the owner's authority. */
  app.post('/machines/home-address', async (request, reply) => {
    refuse_page(request);
    const settings = home_address_settings(request.body);
    const { config_path, control_socket } = restart_paths();
    write_home_address(services.config, config_path, settings, process.env);
    restart_after(reply, control_socket);
    return { restarting: true };
  });
  app.patch<{ Params: { machine_id: string } }>('/machines/:machine_id', async (request) => {
    const body = request.body;
    if (!is_record(body) || body instanceof JsonNumber)
      throw new PlannerError('validation', 'Machine settings must be an object');
    services.database.write((tx) => edit_machine(tx, request.params.machine_id, body));
    const response = await machine_views(services);
    return response.machines.find((machine) => machine.machine_id === request.params.machine_id)!;
  });
  app.post('/machines', async (request) => {
    const body = request.body;
    if (
      !is_record(body) ||
      body instanceof JsonNumber ||
      Object.keys(body).some((key) => key !== 'name' && key !== 'platform') ||
      typeof body.name !== 'string'
    )
      throw new PlannerError('validation', 'Machine registration requires a name');
    const grant = services.database.write((tx) =>
      register_machine(
        tx,
        body.name as string,
        Object.hasOwn(body, 'platform') ? body.platform : 'darwin',
      ),
    );
    await app.executor_registry?.ensure(grant.machine_id);
    return grant;
  });
  app.post('/machines/join-command', async (request) => {
    const body = request.body;
    if (
      !is_record(body) ||
      body instanceof JsonNumber ||
      Object.keys(body).length !== 1 ||
      typeof body.name !== 'string'
    )
      throw new PlannerError('validation', 'A join command requires a machine name');
    if (services.config.trusted_ingress_canonical_origin === null)
      throw new PlannerError(
        'validation',
        'Set trusted_ingress_canonical_origin before you add a machine',
      );
    let home_url: string;
    let revision: string;
    try {
      home_url = validate_server_address(services.config.trusted_ingress_canonical_origin);
      revision = require_released_revision(services.config.app_sha);
    } catch (error) {
      throw new PlannerError(
        'validation',
        error instanceof Error ? error.message : 'Invalid join command configuration',
      );
    }
    const grant = services.database.write((tx) =>
      register_machine(tx, body.name as string, 'darwin'),
    );
    const command = join_command(home_url, revision, grant.machine_id, grant.credential);
    await app.executor_registry?.ensure(grant.machine_id);
    return { machine_id: grant.machine_id, home_url, command, credential: grant.credential };
  });
  app.post<{ Params: { machine_id: string } }>(
    '/machines/:machine_id/credential',
    async (request) => {
      const grant = services.database.write((tx) =>
        replace_credential(tx, request.params.machine_id),
      );
      // The home identity has no executor owner until its first credential.
      await app.executor_registry?.ensure(grant.machine_id);
      return grant;
    },
  );
};
