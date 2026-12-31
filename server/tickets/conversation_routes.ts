import type { Database } from '../core/database/contracts.ts';
import { delete_ticket, preview_deletion } from './deletion.ts';
import { discover_model, require_usable_model } from '../conversation/backend_state.ts';
import { account_choice } from '../agent_accounts/choice.ts';
import { runs_on_first_account } from '../agent_accounts/index.ts';
import { apply } from './core/apply.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { requestContext } from '../core/authority/identity.ts';
import { CHIEF, PlannerError } from '../core/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import {
  named_choice,
  parse_owner_send_body,
  conversation_message_content,
  delivery_fate_json,
} from '../conversation/http.ts';
import { attachment_send_admission } from '../conversation/attachment_send_admission.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import type { ConversationStartValues } from '../runtime/logic/conversation_start_resolution.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { send_message } from '../message_delivery/service.ts';
import { declared_client } from '../client_versions/identity.ts';
import { run_owner_send, type OwnerSendTarget } from '../message_delivery/owner_sends.ts';
import * as data from './data/index.ts';
import { keep_proposal_message } from '../proposal_editor/messages.ts';
import { ticket_detail, ticket_json } from './views.ts';
import { body_str, body_opt_str } from './routes.ts';
import { ticket_start_values } from './resource_versions.ts';
import { restart_worker } from './worker_restart.ts';
import type { EmployeeLaunchConfiguration } from './contracts.ts';
function conversations(services: AreaServices): ConversationSystem {
  if (!services.conversationSystem) throw new Error('conversation system is unavailable');
  return services.conversationSystem;
}
function start_values_json(
  database: Database,
  values: ConversationStartValues,
): Record<string, unknown> {
  return {
    backend_key: values.backend_key,
    model: values.model,
    reasoning_effort: values.reasoning_effort,
    account_id: values.account_id,
    runs_on_first_account: database.read((sql) => runs_on_first_account(sql, values.machine_id)),
    workspace_folder:
      values.workspace_path_policy === 'executor_default' ? null : values.workspace_folder,
    workspace_path_policy: values.workspace_path_policy,
  };
}
async function resolve_configuration(
  services: AreaServices,
  ticket_id: string,
  backend: string,
  model: string,
  effort: string | null,
  account: unknown,
): Promise<EmployeeLaunchConfiguration> {
  const employee_backend = require_conversation_backend_key(backend);
  const { target, employee_account_id } = services.database.read((sql) => {
    const saved = data.read_ticket(sql, ticket_id);
    return {
      target: saved.machine_id,
      employee_account_id: account_choice(sql, account, employee_backend, saved, saved.machine_id),
    };
  });
  await discover_model(services.database, target, employee_backend, model, employee_account_id);
  services.database.read((sql) => {
    const machine_id = data.read_ticket(sql, ticket_id).machine_id;
    require_usable_model(sql, employee_backend, model, machine_id, employee_account_id);
  });
  return {
    employee_backend,
    employee_launch_model: model,
    employee_launch_reasoning_effort: effort,
    employee_account_id,
  };
}
export const conversation_routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.post<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/recheck-worker-cleanup',
    async (request) => {
      const ticket_id = request.params.ticket_id;
      const principal = services.identity(request).principal;
      services.database.read((sql) => {
        data.read_ticket(sql, ticket_id);
        requireAbove(sql, principal, { kind: 'ticket', id: ticket_id });
      });
      const result = await conversations(services).recheck_worker_cleanup!(ticket_id);
      return { complete: result.complete, reason: result.reason, scope: result.scope };
    },
  );
  app.put<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/employee-configuration', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const { employee_account_id: account, ...raw } = request.body;
    const keys = ['employee_backend', 'employee_launch_model', 'employee_launch_reasoning_effort'];
    if (Object.keys(raw).sort().join(',') !== keys.sort().join(',')) {
      throw new PlannerError(
        'validation',
        'Worker configuration update requires the exact complete body',
      );
    }
    const resolved = await resolve_configuration(
      services,
      request.params.ticket_id,
      body_str(raw, 'employee_backend'),
      body_str(raw, 'employee_launch_model'),
      body_opt_str(raw, 'employee_launch_reasoning_effort'),
      account,
    );
    const now = services.clock.nowUnix();
    const ticket = services.database.write((tx) =>
      apply(tx, 'employee_configuration', request.params.ticket_id, { ...resolved, now }),
    );
    return services.database.read((sql) =>
      ticket_detail(sql, ticket.id, now, requestContext(request, sql).principal),
    );
  });
  app.post<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/restart-worker', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const backend = body_opt_str(request.body, 'employee_backend');
    const model = body_opt_str(request.body, 'employee_launch_model');
    if ((backend === null) !== (model === null)) {
      throw new PlannerError(
        'validation',
        'a launch configuration needs both a backend and a model',
      );
    }
    const rerun_command = request.body.rerun_command === true;
    const account = request.body.employee_account_id;
    if (account !== undefined && backend === null)
      throw new PlannerError('validation', 'an account needs a backend and a model');
    if (rerun_command && backend !== null)
      throw new PlannerError('validation', 'a rerun of a command takes no launch configuration');
    const effort = body_opt_str(request.body, 'employee_launch_reasoning_effort');
    const resolved =
      backend !== null && model !== null
        ? await resolve_configuration(
            services,
            request.params.ticket_id,
            backend,
            model,
            effort,
            account,
          )
        : null;
    return restart_worker(
      conversations(services),
      services.database,
      services.identity(request).principal,
      request.params.ticket_id,
      {
        now: () => services.clock.nowUnix(),
        rerun_command,
        write_employee_configuration:
          resolved === null
            ? null
            : (tx, now) => {
                apply(tx, 'employee_configuration', request.params.ticket_id, {
                  ...resolved,
                  now,
                });
              },
      },
    );
  });
  app.get<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/deletion',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return preview_deletion({
        database: services.database,
        conversations: services.conversationSystem,
        principal: services.identity(request).principal,
        id: request.params.ticket_id,
      });
    },
  );
  app.delete<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id', async (request) => {
    const query = new URL(request.url, 'http://panels.invalid').searchParams;
    const deleted = await delete_ticket(
      {
        database: services.database,
        conversations: services.conversationSystem,
        principal: services.identity(request).principal,
        id: request.params.ticket_id,
      },
      query.get('confirmation'),
      () => services.clock.nowUnix(),
    );
    return { ok: true, ...deleted };
  });
  const chat = '/managers/chief/conversation';
  app.get(chat, async () => ({
    conversation_id: conversation_start.read_agent_conversation(services.database, CHIEF_AGENT_KEY),
  }));
  app.get(chat + '/start-values', async () =>
    start_values_json(services.database, conversation_start.agent_resolve(services.database)),
  );
  app.post(chat + '/reset', async (request) => {
    await conversation_start.reset_agent_conversation(
      conversations(services),
      services.database,
      CHIEF_AGENT_KEY,
      services.identity(request).principal,
    );
    return { conversation_id: null };
  });
  app.get<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/conversation/start-values', async (request) => {
    return services.database.read((sql) =>
      ticket_start_values(sql, services.database, request.params.ticket_id),
    );
  });
  app.post<{
    Params: {
      ticket_id: string;
    };
  }>('/tickets/:ticket_id/conversation/reset', async (request) => {
    const now = services.clock.nowUnix();
    await conversation_start.reset_ticket_conversation(
      conversations(services),
      services.database,
      request.params.ticket_id,
      { now, principal: services.identity(request).principal },
    );
    return services.database.read((sql) =>
      ticket_json(data.read_ticket(sql, request.params.ticket_id), now),
    );
  });
  for (const { kind, path } of [
    { kind: 'chief' as const, path: chat + '/send' },
    { kind: 'ticket' as const, path: '/tickets/:ticket_id/conversation/send' },
  ]) {
    app.post<{
      Params: {
        ticket_id?: string;
      };
    }>(path, async (request, reply) => {
      const parsed = parse_owner_send_body(request.body, reply);
      if (parsed === null) return;
      const identity = services.identity(request);
      const target: OwnerSendTarget = {
        kind,
        id: kind === 'chief' ? CHIEF.id : request.params.ticket_id!,
      };
      const system = conversations(services);
      return run_owner_send(
        services.database,
        system,
        identity.principal,
        target,
        parsed,
        async (sent, recording_receipt) => {
          const { proposal_stage: place, sender_message_id: message_id } = sent;
          const body =
            kind === 'chief' && place && message_id !== null
              ? {
                  ...sent,
                  content: services.database.write((tx) =>
                    keep_proposal_message(tx, {
                      message_id,
                      place,
                      content: sent.content,
                      now: services.clock.nowUnix(),
                    }),
                  ),
                }
              : sent;
          const created_conversation_id = conversation_start.new_conversation_id();
          const admission = attachment_send_admission(
            services.database,
            services.config.db_path,
            body.content,
            body.sender_message_id,
            { kind, id: target.id, expected_conversation_id: body.conversation_id },
            target,
            identity.principal,
          );
          const delivered = await send_message(
            system,
            services.database,
            services.clock,
            identity,
            target,
            admission !== null
              ? (id) => admission.content(id)
              : async (id) => conversation_message_content(id, body.content),
            body.mode,
            {
              admission,
              conversation_id: body.conversation_id,
              created_conversation_id,
              named_choice: named_choice(body),
              owner_read_through_sequence: body.owner_read_through_sequence,
              sender_message_id: body.sender_message_id,
              sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
              reconciles_sequence: body.reconciles_sequence,
              recording_receipt,
            },
          );
          return {
            conversation_id: delivered.conversation_id,
            ...delivery_fate_json(delivered.fate),
          };
        },
        declared_client(request.headers['x-regular-staff-client']),
      );
    });
  }
};
