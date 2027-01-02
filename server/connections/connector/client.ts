import { createHash } from 'node:crypto';
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { disabled_google_api } from './google_api.ts';
import type { DisabledGoogleApi, ToolEffect } from '../../shared/connections.ts';
import { check_request, check_tools } from './checks.ts';
import { tool_effect } from './tool_effect.ts';
import { NO_ANSWER, NO_ANSWER_MESSAGE } from '../contracts.ts';
import { LOGIN_HEADER } from './messages.ts';
import type { ServiceRefusal } from './messages.ts';
import { NOT_ANSWERED } from './process.ts';
import type { Connector } from './process.ts';

/** What the connector says about one saved login. */
export interface ConnectorLogin {
  id: string;
  service: string;
  status: string;
  alias: string;
  authType: string;
  displayName: string | null;
  providerAccountId: string | null;
}
export interface ConnectorTool {
  tool: string;
  description: string;
  effect: ToolEffect;
  input_schema: Record<string, unknown>;
}
export interface SignInRequest {
  authorizationUrl: string;
  connectionRequestId: string;
  expiresAt: string;
}
export interface ConnectorFailure {
  google_api?: DisabledGoogleApi;
  ok: false;
  code: string;
  message: string;
  /** What the service answered. Null if the request did not reach it. */
  status: number | null;
  retry_after: string | null;
  /** The `Link` header of a direct request. */
  link: string | null;
  /** The request left, and nobody can say what the service did with it. */
  unclear: boolean;
}
export type ConnectorOutcome = { ok: true; data: unknown } | ConnectorFailure;
export interface ConnectorAuth {
  type: string;
  clientFields?: ConnectorField[];
  fields?: ConnectorField[];
}
export interface ConnectorField {
  key: string;
  label: string;
  inputType: string;
  required: boolean;
  secret: boolean;
  placeholder?: string;
  description?: string;
}
export const LOGIN_IS_DEAD = new Set([
  'oauth_reauth_required',
  'oauth_token_expired',
  'connection_not_found',
  'credential_expired',
]);
/** A service also refuses one calendar or one page this way, while the login still works. */
export const LOGIN_CAN_BE_DEAD = new Set([
  'authorization_failed',
  'oauth_refresh_unavailable',
  // A ready-made check says this for each 401 and 403.
  'trigger_connection_error',
]);
/**
 * The connector says this itself, such as "Connect slack with OAuth first.", when the account has a
 * key and a direct request needs a sign-in. It has no code of its own.
 */
export const OTHER_WAY_IN = /^(?:Connect|Configure) .+ first\.$/;
export const DIRECT_NEEDS_OTHER_WAY = 'direct_not_possible';

/** The connector writes the network code. With these, no request reached the service. */
export const NOT_SENT = /\((?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)\)$/;
/** The tool of an MCP address names its own fault, and the connector gives it as an unclear one. */
export const NAMED_BY_TOOL = / MCP tool \S+ returned an error: /;
/** The words of the connector name its own parts, and can repeat a key. */
const PLAIN_WORDS: Readonly<Record<string, string>> = {
  credential_verification_failed: 'The service did not accept this key.',
  invalid_input: 'The service did not accept what you entered. Check it and try again.',
  oauth_client_config_required: 'This service needs an ID and a secret that you make there.',
  mcp_oauth_failed:
    'Regular Staff found no sign-in at this address. Check the address, or use a key.',
};
export const ADDRESS_REFUSED =
  'Regular Staff cannot use this address. It must be a public address.';
/** A service with fields of its own, such as an address, can also be away. */
export const FIELDS_REFUSED =
  'The service did not answer, or it did not accept this. Check what you entered.';

export function login_state(outcome: ConnectorOutcome): 'works' | 'dead' | 'unsure' {
  if (outcome.ok) return 'works';
  if (LOGIN_IS_DEAD.has(outcome.code)) return 'dead';
  // A service at its own address has no code for this.
  if (outcome.status === 401) return 'unsure';
  if (
    outcome.google_api ||
    (outcome.status === 403 &&
      /insufficient (?:authentication )?(?:scopes?|permissions?)|rejected the endpoint scope|does not have sufficient permissions/i.test(
        outcome.message,
      ))
  )
    return 'works';
  return LOGIN_CAN_BE_DEAD.has(outcome.code) ? 'unsure' : 'works';
}

type McpAnswer = 'works' | 'login_refused' | 'refused' | 'not_reached';
interface ConnectorValue {
  status: number;
  value: unknown;
  refusal: ServiceRefusal | null;
  unanswered: boolean;
  address_refused?: { after_change: boolean };
}
export class ConnectorClient {
  private readonly process: Connector;
  constructor(process: Connector) {
    this.process = process;
  }
  private async request(
    method: string,
    path: string,
    body?: unknown,
    options: {
      login?: string;
      public_origin?: string;
      renews_at?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<ConnectorValue> {
    const answer = await this.process.call(
      options.public_origin ?? null,
      {
        method,
        path,
        headers: {
          'content-type': 'application/json',
          ...(options.login ? { [LOGIN_HEADER]: options.login } : {}),
        },
        body: body === undefined ? null : JSON.stringify(body),
        ...(options.login && options.renews_at !== undefined
          ? { renews: { login: options.login, expires_at: options.renews_at } }
          : {}),
      },
      options.signal,
    );
    let value: unknown = null;
    try {
      value = JSON.parse(answer.body);
    } catch {
      // A page or an empty answer.
    }
    const { status, refusal, unanswered, address_refused } = answer;
    return { status, value, refusal, unanswered, address_refused };
  }
  private async read(
    method: string,
    path: string,
    body?: unknown,
    options?: { login?: string; public_origin?: string; words?: Record<string, string> },
  ): Promise<unknown> {
    const { status, value } = await this.request(method, path, body, options);
    const record = is_record(value) ? value : {};
    if (status >= 400) {
      const error = is_record(record.error) ? record.error : record;
      const code = String(error.code ?? error.errorCode ?? 'unknown');
      console.warn('the connector refused a call', method, path.split('?')[0], status, code);
      throw new PlannerError(
        status === 404 ? 'not_found' : 'validation',
        status >= 500
          ? NOT_ANSWERED
          : (options?.words?.[code] ?? PLAIN_WORDS[code] ?? 'The service refused this request.'),
      );
    }
    return path.startsWith('/v1/') ? record.data : value;
  }
  async logins(): Promise<ConnectorLogin[]> {
    return (await this.read('GET', '/v1/connections')) as ConnectorLogin[];
  }
  async login(id: string): Promise<ConnectorLogin> {
    return (await this.read(
      'GET',
      '/v1/connections/by-id/' + encodeURIComponent(id),
    )) as ConnectorLogin;
  }
  private readonly listed_tools = new Map<string, ConnectorTool[]>();
  /** The list of a known service changes only with the connector. An MCP address can change it. */
  async tools(service: string, is_mcp: boolean): Promise<readonly ConnectorTool[]> {
    const known = this.listed_tools.get(service);
    if (known) return known;
    const tools = await this.read_tools(service, is_mcp);
    if (!is_mcp) this.listed_tools.set(service, tools);
    return tools;
  }
  private async read_tools(service: string, is_mcp: boolean): Promise<ConnectorTool[]> {
    interface Action {
      name: string;
      description: string;
      operationType: string;
      inputSchema: Record<string, unknown>;
    }
    const named = encodeURIComponent(service);
    // The answer about a service of the list holds its actions and its checks. An MCP address has
    // no checks and is not in that list.
    const { actions: raw, triggers = [] } = is_mcp
      ? { actions: (await this.read('GET', '/v1/actions?service=' + named)) as Action[] }
      : ((await this.read('GET', '/api/providers/' + named)) as {
          actions: Action[];
          triggers?: Parameters<typeof check_tools>[0];
        });
    const actions = raw.map((action) => ({
      tool: action.name,
      description: action.description,
      effect: tool_effect(service, action.name, action.operationType, is_mcp),
      input_schema: action.inputSchema,
    }));
    return [...actions, ...check_tools(triggers)];
  }
  /** A path of "" hides the whole input from the connector's own list of runs. */
  async run(
    service: string,
    tool: string,
    login: string,
    input: unknown,
    is_mcp: boolean,
    signal?: AbortSignal,
  ): Promise<ConnectorOutcome> {
    // An MCP server can have a tool of its own whose name looks like a check.
    const check = is_mcp ? null : check_request(service, tool, input);
    if (check)
      return outcome(
        service,
        await this.request('POST', check.path, check.body, { login, signal }),
      );
    return outcome(
      service,
      await this.request(
        'POST',
        '/v1/actions/' + encodeURIComponent(`${service}.${tool}`),
        { input, redactInputPaths: [''] },
        { login, signal },
      ),
    );
  }
  async direct(
    service: string,
    login: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<ConnectorOutcome> {
    const answer = await this.request('POST', '/v1/proxy/' + encodeURIComponent(service), input, {
      login,
      signal,
    });
    const given = outcome(service, answer);
    return !given.ok && answer.refusal === null && OTHER_WAY_IN.test(given.message)
      ? { ...given, code: DIRECT_NEEDS_OTHER_WAY }
      : given;
  }
  /**
   * Renews a login that ends at this time. The connector renews only for a request, so this names
   * one, and the connector process does not send it.
   */
  async renew(service: string, login: string, expires_at: number): Promise<ConnectorOutcome> {
    return outcome(
      service,
      await this.request(
        'POST',
        '/v1/proxy/' + encodeURIComponent(service),
        { method: 'GET', endpoint: '/' },
        { login, renews_at: expires_at },
      ),
    );
  }
  /** The connector takes a copy. */
  async save_file(path: string, name: string): Promise<{ fileId: string }> {
    const { status, body } = await this.process.call(null, {
      method: 'POST',
      path: '/api/files',
      headers: {},
      body: null,
      file: { path, name },
    });
    if (status !== 200) throw new PlannerError('validation', 'The file could not be saved.');
    return JSON.parse(body) as { fileId: string };
  }
  async setup(service: string): Promise<ConnectorAuth[]> {
    const setup = (await this.read(
      'GET',
      `/v1/providers/${encodeURIComponent(service)}/setup`,
    )) as { auth: ConnectorAuth[] };
    return setup.auth;
  }
  /**
   * The connector keeps one setup for each service, and the next one replaces it. Each login takes
   * a copy of the setup that it started with. A client name turns that copy off, so none goes here.
   */
  async save_client(service: string, fields: Record<string, string>): Promise<void> {
    const { clientId, clientSecret, ...extra } = fields;
    await this.read('PUT', '/api/oauth/configs/' + encodeURIComponent(service), {
      clientId,
      clientSecret,
      ...(Object.keys(extra).length ? { extra } : {}),
    });
  }
  async start_sign_in(service: string, public_origin: string): Promise<SignInRequest> {
    return (await this.read(
      'POST',
      `/v1/connections/${encodeURIComponent(service)}/connect`,
      {},
      { public_origin },
    )) as SignInRequest;
  }
  async sign_in(
    id: string,
  ): Promise<{ status: string; appId: string | null; errorMessage: string | null }> {
    return (await this.read('GET', '/v1/connection-requests/' + encodeURIComponent(id))) as {
      status: string;
      appId: string | null;
      errorMessage: string | null;
    };
  }
  /** The service sends the person back with this query. It holds a one-time code. */
  async finish_sign_in(query: string, public_origin: string): Promise<void> {
    await this.request('GET', '/oauth/callback' + query, undefined, { public_origin });
  }
  async connect_with_key(service: string, fields: Record<string, string>): Promise<ConnectorLogin> {
    const { apiKey, ...extra } = fields;
    return (await this.read(
      'POST',
      `/v1/connections/${encodeURIComponent(service)}/connect/api-key`,
      { apiKey, ...(Object.keys(extra).length ? { extra } : {}) },
    )) as ConnectorLogin;
  }
  /** An MCP address takes its key as one header, or custom headers. */
  async connect_with_mcp_key(service: string, key: string): Promise<ConnectorLogin> {
    return await this.connect_with_fields(service, { Authorization: key });
  }
  async connect_with_fields(
    service: string,
    values: Record<string, string>,
  ): Promise<ConnectorLogin> {
    return (await this.read(
      'POST',
      `/v1/connections/${encodeURIComponent(service)}/connect/custom-credential`,
      { values },
      { words: { credential_verification_failed: FIELDS_REFUSED } },
    )) as ConnectorLogin;
  }
  /** At a service such as Google, `revoke` ends each login of that person, also a newer one. */
  async disconnect(login: ConnectorLogin, revoke: boolean): Promise<void> {
    await this.read('DELETE', '/api/connections/' + encodeURIComponent(login.service), {
      connectionName: login.alias,
      revoke,
    });
  }
  /**
   * One saved entry for each address and way to sign in. Each account of it is a login. A sign-in
   * is registered for one address of this home, so another home address needs another entry.
   */
  async mcp_service(
    address: string,
    way:
      | { auth: 'oauth2'; public_origin: string }
      | {
          auth: 'headers';
          headers?: readonly { name: string; prefix: string }[];
          sealed_endpoint?: boolean;
        },
  ): Promise<string> {
    const { auth } = way;
    const public_origin = way.auth === 'oauth2' ? way.public_origin : undefined;
    const sealed_endpoint = way.auth === 'headers' && way.sealed_endpoint === true;
    // Never write a secret-bearing URL into the connector's plain-text custom_mcp table.
    const stored_endpoint = sealed_endpoint ? new URL(address).origin + '/' : address;
    const header_defs =
      way.auth === 'headers'
        ? [
            ...(sealed_endpoint ? [{ name: 'X-Regular-Staff-Sealed-Endpoint', prefix: '' }] : []),
            ...(way.headers && way.headers.length > 0
              ? way.headers.map(({ name, prefix }) => ({ name, prefix }))
              : sealed_endpoint
                ? []
                : [{ name: 'Authorization', prefix: 'Bearer ' }]),
          ]
        : undefined;
    // Only the connector reads this name. It takes 100 characters and each name one time.
    const displayName =
      'mcp ' +
      createHash('sha256')
        // Two sealed addresses of one host can be two servers with tools of their own.
        .update(JSON.stringify([address, auth, public_origin, header_defs]))
        .digest('hex')
        .slice(0, 32);
    const saved = (await this.read('GET', '/api/custom-mcp')) as Array<{
      service: string;
      displayName: string;
    }>;
    const same = saved.find((entry) => entry.displayName === displayName);
    if (same) return same.service;
    const { service } = (await this.read(
      'POST',
      '/api/custom-mcp',
      {
        displayName,
        endpoint: stored_endpoint,
        transport: 'streamable_http',
        auth: auth === 'oauth2' ? { type: 'oauth2' } : { type: 'headers', headers: header_defs },
      },
      { public_origin, words: { invalid_input: ADDRESS_REFUSED } },
    )) as { service: string };
    return service;
  }
  /** False if the service did not give its tools to this login. */
  async read_mcp_tools(service: string, login: string | null): Promise<McpAnswer> {
    const { status, value, refusal } = await this.request(
      'POST',
      `/api/custom-mcp/${encodeURIComponent(service)}/sync`,
      login ? { connectionId: login } : {},
    );
    if (status < 400 && !(is_record(value) && value.syncError !== undefined)) return 'works';
    if (refusal === null) return 'not_reached';
    return refusal.status === 401 || refusal.status === 403 ? 'login_refused' : 'refused';
  }
}
/** A timeout says nothing about the work, also when the service calls it a refusal. */
const is_unclear_status = (status: number): boolean =>
  status >= 500 || status === 408 || status === 499;
const is_refusal = (status: unknown): boolean =>
  typeof status === 'number' && status >= 400 && status < 500;
function outcome(
  service: string,
  { status, value, refusal, unanswered, address_refused }: ConnectorValue,
): ConnectorOutcome {
  const record = is_record(value) ? value : {};
  if (address_refused)
    return {
      ok: false,
      code: 'address_refused',
      message: address_refused.after_change
        ? 'A name or an ID in the input changes the address of a request, so that request was not sent, but an earlier part of this tool was'
        : 'A name or an ID in the input changes the address of the request, so nothing was changed. Use the plain name or ID.',
      status: null,
      retry_after: null,
      link: null,
      unclear: address_refused.after_change,
    };
  if (status < 400 && record.success === true) return { ok: true, data: record.data ?? null };
  const message = String(record.message ?? 'The service refused this request.');
  // The connector says 504 when it stopped waiting. The service can have done the work.
  if (unanswered || status === 504)
    return {
      ok: false,
      code: NO_ANSWER,
      message: NO_ANSWER_MESSAGE,
      status: null,
      retry_after: null,
      link: null,
      unclear: true,
    };
  const code = String(record.errorCode ?? 'unknown');
  const google_api =
    (code === 'authorization_failed' || code === 'trigger_connection_error') &&
    (refusal?.status ?? status) === 403
      ? disabled_google_api(service, message)
      : undefined;
  const details = is_record(record.data) ? record.data : {};
  const headers = is_record(details.headers) ? details.headers : {};
  return {
    ok: false,
    code,
    ...(google_api && { google_api }),
    message: google_api
      ? `${google_api.name} is off in this Google project. ${google_api.address ? 'Open ' + google_api.address : 'Open the API in Google Cloud Console'}. Press Enable, wait a few minutes, then try again.`
      : message,
    status: refusal?.status ?? null,
    retry_after: refusal?.retry_after ?? null,
    link: typeof headers.link === 'string' ? headers.link : null,
    unclear:
      // An answer that the connector cannot read has no refusal, and a status of the connector.
      (is_unclear_status(refusal?.status ?? 0) || (status >= 500 && !is_refusal(details.status))) &&
      code !== 'executor_unavailable' &&
      !code.startsWith('oauth_') &&
      !NOT_SENT.test(message) &&
      !NAMED_BY_TOOL.test(message),
  };
}
