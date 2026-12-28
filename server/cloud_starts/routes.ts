/** Starts the cloud task of a Ticket with the key of its Project, or asks a person for that key. */
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { is_record } from '../core/records.ts';
import { find_metadata } from '../connections/keys/data.ts';
import { MAX_NAME_LENGTH, secret_values } from '../connections/keys/index.ts';
import * as key_requests from '../connections/keys/requests/actions.ts';
import { connection_key_requests } from '../connections/keys/requests/data.ts';
import type { CredentialRequestOperations } from '../connections/keys/requests/service.ts';
import { Vault } from '../connections/vault.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { HomeCloudStart } from '../drivers/core/cloud_start.ts';
import { CLOUD_START_PATH } from '../executor/service_calls.ts';
import { readProject } from '../projects/data/index.ts';
import type { CloudStart } from '../shared/cloudStarts.ts';
import { read_ticket } from '../tickets/data/index.ts';
import * as data from './data.ts';

const MAXIMUM_TEXT_CHARACTERS = 1_000;

interface Wanted {
  readonly label: string;
  readonly start: HomeCloudStart;
  readonly project: { readonly id: string; readonly name: string };
}
export function create_cloud_start_routes(
  operations: CredentialRequestOperations | null,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const { database, saved_keys } = services;
    const now = () => services.clock.nowUnix();
    const vault = new Vault(database, services.config.db_path, now);

    /** What the Ticket of this caller can start, or why it cannot. */
    function wanted({ principal }: RequestContext): Wanted | string {
      return database.read((sql) => {
        const ticket = principal.kind === 'ticket' ? read_ticket(sql, principal.id) : null;
        const driver = ticket && built_in_driver_of(ticket.employee_backend);
        if (!driver?.cloud_start)
          throw new PlannerError(
            'agent_forbidden',
            'The agent of this Ticket starts no such task.',
          );
        const { label } = driver.client;
        if (ticket!.project_id === null)
          return `A Ticket needs a Project for ${label}, because its scheduled task belongs to one.`;
        return { label, start: driver.cloud_start, project: readProject(sql, ticket!.project_id) };
      });
    }
    async function ask_for_key(
      { runtime }: CredentialRequestOperations,
      ctx: RequestContext,
      { label, start, project }: Wanted,
    ): Promise<string> {
      return await runtime.core.record_events_transaction(ctx.conversationId!, (tx) => {
        const origin = key_requests.origin_conversation(tx, ctx);
        const waiting = data.waiting_key_request(tx, origin, project.id);
        if (waiting !== null) return { value: waiting, payloads: [] };
        const { fields, ...words } = start.key;
        const usual = `${label}: ${project.name}`.slice(0, MAX_NAME_LENGTH - 5);
        let name = usual;
        for (let next = 2; find_metadata(tx, { scheme: 'local', name }); next += 1)
          name = `${usual} ${next}`;
        const request = {
          ...{ request_id: randomUUID(), name, ...words, auth_kind: 'fields' },
          fields: fields.map((field) => ({ name: field, file: false })),
          ...{ header_name: null, replacement: null },
        };
        const { value, payloads } = key_requests.create(tx, request, { ctx, now: now(), vault });
        const [{ request_id }] = value;
        data.mark_key_request(tx, request_id, project.id);
        return { value: request_id, payloads };
      });
    }
    /** Another chat got the key of this Project first. */
    async function close_card(
      { runtime }: CredentialRequestOperations,
      { conversationId }: RequestContext,
      project_id: string,
    ): Promise<void> {
      const read = (sql: Parameters<typeof data.waiting_key_request>[0]) =>
        data.waiting_key_request(sql, conversationId!, project_id);
      if (database.read(read) === null) return;
      await runtime.core.record_events_transaction(conversationId!, (tx) => {
        const waiting = read(tx);
        if (waiting === null) return { value: null, payloads: [] };
        const body = connection_key_requests.read(tx, waiting);
        body.state = 'reused';
        return { value: null, payloads: [connection_key_requests.update(tx, body, now())] };
      });
    }

    app.post(CLOUD_START_PATH, async (request): Promise<CloudStart> => {
      const { text, card } = is_record(request.body) ? request.body : {};
      if (
        typeof text !== 'string' ||
        text.length > MAXIMUM_TEXT_CHARACTERS ||
        (card !== null && typeof card !== 'string')
      )
        throw new PlannerError('validation', 'A start has a short text and a card.');
      const ctx = services.identity(request);
      const found = wanted(ctx);
      if (typeof found === 'string') return { state: 'refused', words: found };
      if (operations === null) throw new HttpError(503, 'the conversation system is unavailable');
      return await operations.shield_operation(async () => {
        const { project, start } = found;
        const key_id = database.read((sql) => data.start_key_of(sql, project.id));
        if (key_id === null) {
          // The card that this turn waits for can have an answer now.
          if (
            card !== null &&
            database.read((sql) => connection_key_requests.read(sql, card)).state === 'rejected'
          )
            return { state: 'refused', words: 'You declined the key for this project.' };
          return { state: 'waits', card: await ask_for_key(operations, ctx, found) };
        }
        await close_card(operations, ctx, project.id);
        const secret = saved_keys.value_of(key_id);
        if (secret === null)
          return {
            state: 'refused',
            words: 'The saved key needs its value again. Enter it in Settings, Connections, Keys.',
          };
        return await start.start(secret_values(secret), text, fetch);
      });
    });
  };
}
