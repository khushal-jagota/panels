import { declared_client } from '../client_versions/identity.ts';
import { SHOW_FULL_DISK_ACCESS } from '../executor/imessage/channel.ts';
import { EARLIEST_APP_SCHEME, type AppScheme } from '../shared/appAddress.ts';
import { IMESSAGE, message_service } from '../shared/message_replies.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { has_user_rights, require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import { requestOrigin } from '../core/http/origin.ts';
import { sendFile } from '../core/http/static.ts';
import { is_record } from '../core/records.ts';
import { file_part, requested_part } from '../files/routes.ts';
import type {
  ConnectionPermission,
  ServiceSetup,
  SetupField,
  ToolChoice,
} from '../shared/connections.ts';
import { compute_key_hash, url_needs_sealing } from './address_fingerprint.ts';
import { with_words } from './cards/data.ts';
import {
  describe_service,
  find_service,
  service_of_address,
  shown_catalog,
} from './catalog/index.ts';
import {
  CONNECTION_WAITS_PATH,
  CONNECTOR_MOUNT_PATH,
  iphone_return_address,
  SIGN_IN_RETURN_PATH,
} from './configuration.ts';
import type { ConnectorField } from './connector/client.ts';
import type { CardAnswer } from './contracts.ts';
import type { FoundMarks } from './found_marks.ts';
import { keep_old_copies } from './old_copies.ts';
import { action_request, invalid, optional_text, text } from './request.ts';
import type { ConnectionOperations } from './service.ts';
import { setup_steps } from './setup_steps.ts';

const PERMISSIONS: readonly ConnectionPermission[] = ['none', 'changes', 'custom'];
const CHOICES: readonly ToolChoice[] = ['allow', 'ask', 'off'];
const ANSWERS: readonly CardAnswer[] = ['once', 'always', 'everything', 'allow_command', 'decline'];

function body_of(request: FastifyRequest): Record<string, unknown> {
  if (!is_record(request.body)) throw invalid('Send a JSON object.');
  return request.body;
}
function one_of<T extends string>(allowed: readonly T[], value: unknown, key: string): T {
  if (!allowed.includes(value as T)) throw invalid(`${key} is ${allowed.join(', ')}.`);
  return value as T;
}
/** Values can be secret, so an error names only the field. */
function fields(value: unknown): Record<string, string> {
  if (!is_record(value)) throw invalid('fields is required.');
  return Object.fromEntries(
    Object.entries(value).map(([key, entered]) => {
      if (typeof entered !== 'string') throw invalid(`${key} must be text.`);
      return [key, entered.trim()];
    }),
  );
}
const setup_field = (field: ConnectorField): SetupField => ({
  key: field.key,
  label: field.label,
  input_type: field.inputType,
  required: field.required,
  secret: field.secret,
  placeholder: field.placeholder ?? null,
  description: field.description ?? null,
});

export function createConnectionRoutes(
  operations: ConnectionOperations | null,
  found_marks?: FoundMarks,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    if (operations && !services.config.test_mode) {
      app.addHook('onListen', async () => {
        await operations.discovery
          .prepare()
          .catch((error) => console.warn('Could not prepare tool search', String(error)));
      });
    }
    const active = (): ConnectionOperations => {
      if (operations === null) throw new HttpError(503, 'the conversation system is unavailable');
      return operations;
    };
    const connected = (): ReadonlySet<string> =>
      new Set(operations?.accounts.list().map(({ service }) => service));
    const home_origin = (request: FastifyRequest): string =>
      services.config.trusted_ingress_canonical_origin ?? requestOrigin(request);
    const public_origin = (request: FastifyRequest): string =>
      home_origin(request) + CONNECTOR_MOUNT_PATH;
    /** Dangerous mode and the answer to a card belong to the User alone. */
    const require_owner = (request: FastifyRequest, message: string): void => {
      if (services.identity(request).principal.kind !== 'owner')
        throw new PlannerError('agent_forbidden', message);
    };
    const require_rights = (request: FastifyRequest, message: string): void =>
      void require_user_rights(services, request, message);
    /** The service and, for a service that a person adds, its address. */
    const wanted = (body: Record<string, unknown>) => {
      const mcp_address = optional_text(body, 'mcp_address');
      return {
        service: mcp_address
          ? service_of_address(mcp_address)
          : find_service(text(body, 'service'), connected()),
        mcp_address,
        account_id: optional_text(body, 'account_id'),
      };
    };

    /** The row on "Found on your computers" that the person finishes by hand. */
    const marks_of_row = async (body: Record<string, unknown>): Promise<string[] | undefined> => {
      if (!is_record(body.found) || !found_marks) return undefined;
      const mark = await found_marks.of(text(body.found, 'machine_id'), text(body.found, 'id'));
      return mark ? [mark] : [];
    };

    app.get('/connections', async (request) => {
      const { accounts, copies, imessage } = active();
      void imessage.look();
      const listed = accounts.list();
      return has_user_rights(services.identity(request).principal)
        ? { accounts: copies.with_disconnect_notes(listed), cloud_accounts: accounts.cloud() }
        : { accounts: listed, cloud_accounts: [] };
    });
    app.get<{ Querystring: Record<string, unknown> }>('/connections/search', async (request) => {
      const home = active();
      return home.discovery.search(home.accounts.list(), request.query);
    });
    app.get('/connections/dangerous-mode', () => active().permissions.dangerous_mode());
    app.put('/connections/dangerous-mode', async (request) => {
      require_owner(request, 'Only the User can change Dangerous mode for connections.');
      const { enabled } = body_of(request);
      if (typeof enabled !== 'boolean') throw invalid('enabled is true or false.');
      return await active().permissions.set_dangerous_mode(enabled);
    });
    app.get('/connections/catalog', async (_request, reply) => {
      reply.header('cache-control', 'private, max-age=3600');
      return shown_catalog(connected());
    });
    app.get<{ Params: { service: string } }>(
      '/connections/services/:service/setup',
      async (request): Promise<ServiceSetup> => {
        const service = find_service(request.params.service, connected());
        const ways = await active().accounts.ways(service);
        const client_fields = (ways.find((way) => way.type === 'oauth2')?.clientFields ?? []).map(
          setup_field,
        );
        const return_address = home_origin(request) + SIGN_IN_RETURN_PATH;
        const { name, google } = describe_service(service);
        return {
          service,
          key_ways: ways.flatMap((way) =>
            way.type === 'api_key' || way.type === 'custom_credential'
              ? [{ auth_type: way.type, fields: (way.fields ?? []).map(setup_field) }]
              : [],
          ),
          client_fields,
          return_address,
          ...setup_steps({ service, name, google }, return_address),
          // Google Ads asks for more than Gmail, so they cannot share a setup.
          saved_setups: active().accounts.saved_setups(
            service,
            (setup) =>
              client_fields.every(({ key, required }) => !required || key in setup) &&
              Object.keys(setup).every((name) => client_fields.some(({ key }) => key === name)),
          ),
        };
      },
    );
    app.get<{ Params: { account: string }; Querystring: { tool?: string } }>(
      '/connections/accounts/:account/tools',
      async ({ params, query }) => {
        const home = active();
        return home.discovery.tools(home.accounts.list(), params.account, query.tool || null, () =>
          home.tools(params.account, query.tool || null),
        );
      },
    );
    app.post<{ Params: { account: string } }>(
      '/connections/accounts/:account/check',
      async (request) => {
        require_rights(request, 'Only the User or The Boss can check an account.');
        return await active().cards.shield_operation(() =>
          active().accounts.retry_google_api(request.params.account),
        );
      },
    );
    app.post('/connections/run', async (request) => {
      return await active().run(services.identity(request), action_request(body_of(request)));
    });
    app.post(CONNECTION_WAITS_PATH, async (request) => {
      const body = body_of(request);
      await active().copies.tell_home_is_back(
        services.identity(request),
        text(body, 'wait_id'),
        optional_text(body, 'account'),
      );
      return { told: true };
    });
    app.post('/connections/files', async (request) => {
      const body = body_of(request);
      if (typeof body.base64 !== 'string') throw invalid('base64 is required.');
      return await active().files.receive(services.identity(request).principal, {
        upload_id: optional_text(body, 'upload_id'),
        name: text(body, 'name'),
        base64: body.base64,
        last: body.last === true,
      });
    });
    app.post('/connections/sign-in-requests', async (request) => {
      const body = body_of(request);
      return await active().accounts.request_sign_in(
        services.identity(request),
        find_service(text(body, 'service'), connected()),
        text(body, 'reason'),
      );
    });
    app.post('/connections/sign-ins', async (request) => {
      const body = body_of(request);
      const own = active().only_for_the_home(optional_text(body, 'service'));
      const target = own
        ? { service: own, mcp_address: null, account_id: optional_text(body, 'account_id') }
        : wanted(body);
      if (own || message_service(target.service))
        require_rights(request, 'Only the User or The Boss can connect this service.');
      return await active().accounts.start_sign_in(
        {
          ...target,
          client: body.client == null ? null : fields(body.client),
          setup_of: optional_text(body, 'setup_of'),
          iphone_scheme:
            body.return_to === 'iphone_app'
              ? (declared_client(request.headers['x-regular-staff-client'])?.address_scheme ??
                EARLIEST_APP_SCHEME)
              : null,
          found_marks: await marks_of_row(body),
        },
        public_origin(request),
      );
    });
    app.get<{ Params: { attempt_id: string } }>(
      '/connections/sign-ins/:attempt_id',
      async (request) => await active().accounts.attempt(request.params.attempt_id),
    );
    app.get<{ Querystring: { account_id?: string } }>('/connections/imessage/macs', (request) => {
      require_rights(request, 'Only the User or The Boss can choose a Mac.');
      const id = request.query.account_id;
      return active().imessage.list(id ? active().accounts.read(id) : undefined);
    });
    app.get<{ Params: { machine_id: string } }>(
      '/connections/mac-folders/:machine_id',
      async (request) => {
        require_rights(request, 'Only the User or The Boss can set up a Mac.');
        return { folders: await active().imessage.folders(request.params.machine_id) };
      },
    );
    app.post<{ Params: { machine_id: string } }>(
      '/connections/mac-folders/:machine_id',
      async (request) => {
        require_rights(request, 'Only the User or The Boss can set up a Mac.');
        await active().imessage.open_folder_settings(request.params.machine_id);
        return {};
      },
    );
    app.post('/connections/imessage/setup', async (request) => {
      require_rights(request, 'Only the User or The Boss can set up iMessage.');
      const body = body_of(request);
      const action = one_of(
        ['status', 'disk', 'contacts', 'automation', SHOW_FULL_DISK_ACCESS],
        body.action,
        'action',
      );
      const { access, helper, turn_off_full_disk_access } = await active().imessage.setup(
        text(body, 'machine_id'),
        action,
      );
      return { access, helper, ...(turn_off_full_disk_access && { turn_off_full_disk_access }) };
    });
    app.post('/connections/keys', async (request) => {
      const body = body_of(request);
      const target = wanted(body);
      if (target.service === IMESSAGE)
        require_rights(request, 'Only the User or The Boss can connect iMessage.');
      const entered = fields(body.fields);
      const header_name = optional_text(body, 'header_name');
      const mcp_headers =
        target.mcp_address && header_name ? [{ name: header_name, prefix: '' }] : undefined;
      const marks = await marks_of_row(body);
      if (marks && target.mcp_address && !target.account_id) {
        const { service, mcp_address } = target;
        const [name, prefix] = header_name ? [header_name, ''] : ['Authorization', 'Bearer '];
        // An address can hold the key itself, and then no header has one.
        const headers = entered.apiKey ? [{ name, prefix, value: entered.apiKey }] : [];
        const sealed = url_needs_sealing(new URL(mcp_address));
        return await active().accounts.connect_copied({
          service,
          account_id: null,
          mcp_address: sealed ? new URL(mcp_address).origin + '/' : mcp_address,
          auth_type: 'custom_credential',
          fields: Object.fromEntries(headers.map(({ name, value }) => [name, value])),
          mcp_headers: headers.map(({ name, prefix }) => ({ name, prefix })),
          ...(sealed ? { mcp_sealed_endpoint: mcp_address } : {}),
          key_mark: compute_key_hash(mcp_address, headers),
          found_marks: marks,
        });
      }
      const mapped_fields =
        mcp_headers && header_name && 'apiKey' in entered
          ? { [header_name]: entered.apiKey! }
          : entered;
      return await active().accounts.connect_with_fields({
        ...target,
        auth_type: one_of(['api_key', 'custom_credential'], body.auth_type, 'auth_type'),
        fields: mapped_fields,
        ...(mcp_headers ? { mcp_headers } : {}),
        ...(marks ? { found_marks: marks } : {}),
      });
    });
    app.put<{ Params: { service: string } }>(
      '/connections/old-copies/:service',
      async (request) => {
        require_rights(request, 'Only the User or The Boss can turn on an old copy.');
        const { on } = body_of(request);
        if (typeof on !== 'boolean') throw invalid('on is true or false.');
        const { service } = request.params;
        if (!services.database.write((tx) => keep_old_copies(tx, service, on)))
          throw new PlannerError('not_found', 'This service is not connected.');
        return { service, on };
      },
    );
    app.delete<{ Params: { account_id: string } }>(
      '/connections/accounts/:account_id',
      async (request) => {
        const { account_id } = request.params;
        const { accounts } = active();
        if (active().only_for_the_home(accounts.read(account_id).service))
          require_rights(request, 'Only the User or The Boss can disconnect this account.');
        const { ended } = await accounts.disconnect(account_id);
        return { disconnected: true, ended };
      },
    );
    app.patch<{ Params: { account: string } }>(
      '/connections/accounts/:account/permissions',
      async (request) => {
        const body = body_of(request);
        const choices = body.choices ?? {};
        if (!is_record(choices)) throw invalid('choices must be an object.');
        const { accounts, permissions } = active();
        const { account_id } = accounts.find(request.params.account);
        await permissions.change(services.identity(request), account_id, {
          permission:
            body.permission == null ? null : one_of(PERMISSIONS, body.permission, 'permission'),
          choices: Object.fromEntries(
            Object.entries(choices).map(([tool, choice]) => [tool, one_of(CHOICES, choice, tool)]),
          ),
        });
        return accounts.show(account_id);
      },
    );
    app.delete<{ Params: { account_id: string; approval_id: string } }>(
      '/connections/accounts/:account_id/scripts/:approval_id',
      async (request) => {
        require_rights(request, 'Only the User or The Boss can take back an approval.');
        const { account_id, approval_id } = request.params;
        await active().permissions.take_back(account_id, approval_id);
        return active().accounts.show(account_id);
      },
    );
    app.post<{ Params: { card_id: string } }>(
      '/connections/cards/:card_id/answer',
      async (request) => {
        // An agent that can change permissions must still not answer its own ask.
        require_owner(request, 'Only the User can answer this.');
        const answer = one_of(ANSWERS, body_of(request).answer, 'answer');
        return with_words(await active().permissions.answer(request.params.card_id, answer));
      },
    );
    app.post<{ Params: { card_id: string } }>('/connections/cards/:card_id/undo', async (request) =>
      with_words(await active().permissions.undo(request.params.card_id)),
    );
    app.post<{ Params: { card_id: string } }>(
      '/connections/cards/:card_id/retry-delivery',
      async (request) => with_words(await active().cards.retry_delivery(request.params.card_id)),
    );
    app.get<{ Params: { card_id: string } }>(
      '/connections/cards/:card_id/result',
      async (request) => active().cards.result(services.identity(request), request.params.card_id),
    );
  };
}

/** The files that a tool gave. A service wrote them, so a browser only saves one. */
export function createServiceFileRoute(
  operations: ConnectionOperations | null,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get<{ Params: { file_id: string } }>(
      '/files/connections/:file_id',
      async (request, reply) => {
        if (!operations) throw new PlannerError('not_found', 'This file is gone.');
        const { principal } = services.identity(request);
        const { path, name } = operations.files.open(principal, request.params.file_id);
        const part = requested_part(request);
        if (part !== undefined) return await file_part(path, part);
        reply
          .header('cache-control', 'private, no-store')
          .header(
            'content-disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          );
        await sendFile(request, reply, path, { mime: 'application/octet-stream' });
        return reply;
      },
    );
  };
}

/** The service sends the browser of the person here, after they approve or refuse. */
export function createSignInReturnRoute(
  operations: ConnectionOperations | null,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get(SIGN_IN_RETURN_PATH, async (request, reply) => {
      const origin = services.config.trusted_ingress_canonical_origin ?? requestOrigin(request);
      const query = request.url.indexOf('?');
      reply
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer');
      let finished: { connected: boolean; iphone_scheme: AppScheme | null } = {
        connected: false,
        iphone_scheme: null,
      };
      try {
        if (operations)
          finished = await operations.accounts.finish_sign_in(
            query < 0 ? '' : request.url.slice(query),
            origin + CONNECTOR_MOUNT_PATH,
          );
      } catch (error) {
        if (!(error instanceof NotTaken)) throw error;
        // The service sent a code that works one time, and nobody used it yet.
        return reply
          .code(503)
          .header('refresh', '5')
          .send(
            return_page('Regular Staff pauses for a moment.', 'This page tries again by itself.'),
          );
      }
      const { connected, iphone_scheme } = finished;
      if (iphone_scheme) return reply.redirect(iphone_return_address(iphone_scheme), 302);
      return return_page(
        connected ? 'You can close this page.' : 'The sign-in did not finish.',
        connected ? 'Regular Staff shows the result.' : 'Go back to Regular Staff and try again.',
      );
    });
  };
}
function return_page(title: string, line: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Regular Staff</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center;margin:24px}h1{font-size:20px;margin:0}p{margin:4px 0;opacity:.7}</style><h1>${title}</h1><p>${line}</p></html>`;
}
