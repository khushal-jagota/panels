import type { FastifyRequest, FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { WorkMoveOwner, WorkMoveRequest } from './contracts.ts';
import { work_move_status } from './data.ts';
import {
  create_operation,
  resume_moves_with_messages,
  visible_operations,
  work_move_runtime,
} from './operations.ts';

function machine_input(input: unknown): string {
  if (!is_record(input) || typeof input.machine_id !== 'string' || !input.machine_id)
    throw new PlannerError('validation', 'Select a machine for the move.');
  return input.machine_id;
}
function request_input(input: unknown): WorkMoveRequest {
  const machine_id = machine_input(input);
  const body = input as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => !['owner', 'machine_id'].includes(key)) ||
    !is_record(body.owner)
  )
    throw new PlannerError('validation', 'Name one Ticket, Manager or The Boss to move.');
  const owner = body.owner;
  if (owner.kind === 'chief' && Object.keys(owner).length === 1)
    return { owner: { kind: 'chief' }, machine_id };
  if (
    ['ticket', 'manager'].includes(String(owner.kind)) &&
    typeof owner.id === 'string' &&
    owner.id &&
    Object.keys(owner).length === 2
  )
    return { owner: owner as WorkMoveOwner, machine_id };
  throw new PlannerError('validation', 'Name one Ticket, Manager or The Boss to move.');
}
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const runtime = work_move_runtime(services.database);
  app.addHook('preClose', async () => {
    runtime.seal();
  });
  app.addHook('onClose', async () => {
    await runtime.settled();
  });
  app.addHook('onReady', async () => {
    const { conversationSystem: system, database, clock } = services;
    const registry = app.executor_registry;
    if (!system || !registry) return;
    // An update or a server move can keep the server closed for a while.
    system.write_admission.on_open(() => {
      for (const operation of resume_moves_with_messages(database))
        runtime.submit(
          {
            ...{ database, system, registry },
            github: services.github,
            now: () => clock.nowUnix(),
            principal: OWNER,
          },
          operation,
        );
    });
  });
  const move_services = (request: FastifyRequest) => {
    if (!services.conversationSystem || !app.executor_registry)
      throw new PlannerError('validation', 'Machine work is unavailable.');
    return {
      database: services.database,
      system: services.conversationSystem,
      registry: app.executor_registry,
      github: services.github,
      now: () => services.clock.nowUnix(),
      principal: services.identity(request).principal,
    };
  };
  app.get('/work-moves/operations', (request) => {
    const actor = services.identity(request).principal;
    const { operation_id } = request.query as { operation_id?: unknown };
    if (operation_id !== undefined && typeof operation_id !== 'string')
      throw new PlannerError('validation', 'Select one move.');
    return {
      operations: services.database.read((sql) => visible_operations(sql, actor, operation_id)),
    };
  });
  app.post('/work-moves/operations', (request, reply) => {
    runtime.assert_open();
    const machine_id = machine_input(request.body);
    const body = request.body as Record<string, unknown>;
    const owner = 'owner' in body ? request_input(body).owner : undefined;
    if (owner === undefined && Object.keys(body).length !== 1)
      throw new PlannerError('validation', 'Select one destination for Move everything.');
    const selected_services = move_services(request);
    const operation = create_operation(selected_services, machine_id, owner);
    runtime.submit(selected_services, operation);
    return reply.code(202).send(operation);
  });
  app.get('/work-moves', (request) => {
    return services.database.read(work_move_status);
  });
  // Old commands must never start work or fall through to a generic HTTP error.
  const retired = async () => {
    throw new PlannerError(
      'validation',
      'This move command has retired. Update the CLI and run panels machine move-work again. No move started.',
    );
  };
  app.post('/work-moves', retired);
  app.post('/work-moves/everything', retired);
};
