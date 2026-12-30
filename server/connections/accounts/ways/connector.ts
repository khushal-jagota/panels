/** The ways of the connector: a page of the service, a key, other fields, or an MCP address. */
import { PlannerError } from '../../../core/contracts.ts';
import { CONNECT_ATTEMPT_SECONDS } from '../../configuration.ts';
import { FIELDS_REFUSED, login_state } from '../../connector/client.ts';
import type { ConnectorClient } from '../../connector/client.ts';
import type { Permissions } from '../../permissions/index.ts';
import type { AccountRow } from '../data.ts';
import type { Logins } from '../logins.ts';
import { check_tool } from '../logic/check_tool.ts';
import type { StartedSignIn, WaysToSignIn } from './contracts.ts';

/** The services where the connector can end a sign-in. A test compares them with the connector. */
export const ENDS_SIGN_INS: ReadonlySet<string> = new Set([
  'attio',
  'bling',
  'box',
  'calendly',
  'canva',
  'conta_azul',
  'discord',
  'dropbox',
  'github',
  'gmail',
  'google_analytics',
  'google_bigquery',
  'google_search_console',
  'googleads',
  'googlecalendar',
  'googlechat',
  'googlecontacts',
  'googledocs',
  'googledrive',
  'googleforms',
  'googlemeet',
  'googlephotos',
  'googlesheets',
  'googleslides',
  'googletasks',
  'intercom',
  'jira',
  'limrun_mcp',
  'linear',
  'linear_mcp',
  'olist_tiny',
  'openalex_mcp',
  'quickbooks',
  'salesforce',
  'slack',
  'twitter',
  'xero',
  'youtube',
  'zendesk',
  'zoom',
]);

export interface ConnectorWaysRuntime {
  readonly client: ConnectorClient;
  readonly permissions: Pick<Permissions, 'for_regular_staff'>;
  readonly logins: Pick<Logins, 'open' | 'remember_check'>;
  now(): number;
}
export function connector_ways(runtime: ConnectorWaysRuntime): WaysToSignIn {
  const { client, permissions, logins, now } = runtime;
  return {
    offered: (ways) => ways,
    async start({ service, mcp_address, setup }, public_origin): Promise<StartedSignIn> {
      const connector_service = mcp_address
        ? await client.mcp_service(mcp_address, { auth: 'oauth2', public_origin })
        : service;
      if (setup) await client.save_client(connector_service, setup);
      const begun = await client.start_sign_in(connector_service, public_origin);
      const attempt_id = begun.connectionRequestId;
      const expires_at = now() + CONNECT_ATTEMPT_SECONDS;
      return {
        started: { attempt_id, sign_in_url: begun.authorizationUrl, expires_at },
        oauth_state: new URL(begun.authorizationUrl).searchParams.get('state'),
        home_follows: false,
        async poll() {
          const { status, appId, errorMessage } = await client.sign_in(attempt_id);
          if (status === 'connected' && appId)
            return {
              state: 'approved',
              login: {
                ...{ connector_service, mcp_address, setup },
                ...{ login_id: appId, auth_type: null, own_login: null },
              },
            };
          if (status === 'expired' || expires_at <= now()) return { state: 'timed_out' };
          if (status === 'failed')
            return { state: /denied/i.test(errorMessage ?? '') ? 'not_approved' : 'failed' };
          return { state: 'waiting' };
        },
      };
    },
    async connect({
      service,
      mcp_address,
      auth_type,
      fields,
      mcp_headers,
      mcp_sealed_endpoint,
      mcp_no_auth,
      person,
    }) {
      if (mcp_address && mcp_no_auth) {
        const connector_service = await client.mcp_service(mcp_address, { auth: 'none' });
        if (!(await client.read_mcp_tools(connector_service, null))) {
          throw new PlannerError('validation', FIELDS_REFUSED);
        }
        return {
          connector_service,
          mcp_address,
          setup: null,
          login_id: null,
          ...(person ? { person } : {}),
          auth_type: 'no_auth',
          own_login: null,
        };
      }
      const sealed = Boolean(mcp_sealed_endpoint);
      // A listed service takes a key itself. Only a service that a person added needs its address.
      const connector_service = mcp_address
        ? await client.mcp_service(mcp_address, {
            auth: 'headers',
            headers: mcp_headers,
            sealed_endpoint: sealed,
          })
        : service;
      const mcp_values: Record<string, string> = {};
      if (sealed && mcp_sealed_endpoint) {
        mcp_values['X-Regular-Staff-Sealed-Endpoint'] = mcp_sealed_endpoint;
      }
      if (mcp_headers && mcp_headers.length > 0) {
        for (const h of mcp_headers) {
          if (h.name in fields) mcp_values[h.name] = fields[h.name]!;
        }
      } else if (!sealed) {
        mcp_values.Authorization = fields.apiKey ?? '';
      }
      const login = await (mcp_address
        ? client.connect_with_fields(connector_service, mcp_values)
        : auth_type === 'api_key'
          ? client.connect_with_key(connector_service, fields)
          : client.connect_with_fields(connector_service, fields));
      // The connector saves a key for an address without a try.
      if (mcp_address && !(await client.read_mcp_tools(connector_service, login.id))) {
        await client.disconnect(login, false);
        throw new PlannerError('validation', FIELDS_REFUSED);
      }
      // Never persist a secret-bearing URL in connection_accounts.mcp_address.
      const stored_mcp_address =
        sealed && mcp_address ? new URL(mcp_address).origin + '/' : mcp_address;
      return {
        ...{ connector_service, mcp_address: stored_mcp_address, setup: null },
        ...{ login_id: login.id, ...(person ? { person } : {}), auth_type: null, own_login: null },
      };
    },
    async works(row: AccountRow) {
      const { account_id, connector_service, mcp_address } = row;
      const tool = check_tool(await client.tools(connector_service, mcp_address !== null));
      if (tool === null) return null;
      const { connector_id } = logins.open(
        await permissions.for_regular_staff(account_id, [tool], {}, row),
      );
      const answer = await client.run(
        connector_service,
        tool,
        connector_id!,
        {},
        mcp_address !== null,
      );
      logins.remember_check(row, answer);
      return login_state(answer) === 'works';
    },
    end: async () => null,
    can_end: (row, others) =>
      row.auth_type === 'oauth2' &&
      ENDS_SIGN_INS.has(row.connector_service) &&
      // `disconnect` leaves the login of a person who has another account here.
      !others.some(
        ({ connector_id, provider_account_id }) =>
          connector_id !== null &&
          provider_account_id !== null &&
          provider_account_id === row.provider_account_id,
      ),
    end_replaced: async () => {},
  };
}
