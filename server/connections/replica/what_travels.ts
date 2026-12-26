/** The one place that decides which part of a login a machine gets. */

/**
 * Google keeps the same refresh key, so a machine can renew these logins itself. It needs the ID
 * and secret of the setup for that. No other service is here: its machine would end the login of
 * the home.
 */
export const RENEWED_ON_MACHINES: ReadonlySet<string> = new Set([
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
  'youtube',
]);

interface SavedLogin {
  authType: string;
  refreshToken?: unknown;
  providerSecret?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}
/** Null: this login never leaves the home. The login of a program has its own rule, `facts_for_machine`. */
export function login_for_machine(service: string, saved: string): string | null {
  const login = JSON.parse(saved) as SavedLogin;
  if (login.authType === 'api_key' || login.authType === 'custom_credential') return saved;
  if (login.authType !== 'oauth2') return null;
  if (RENEWED_ON_MACHINES.has(service)) return saved;
  const { refreshToken: _refresh, providerSecret, metadata = {}, ...kept } = login;
  const {
    oauthClientConfig: _config,
    oauthClientSecretExtra,
    oauthClientId: _id,
    ...told
  } = metadata;
  // Some services, such as Etsy, sign each call with the secret of the setup.
  const { oauthRefreshParameters: _parameters, ...signs_with } = providerSecret ?? {};
  if (Object.keys({ ...signs_with, ...(oauthClientSecretExtra as object | undefined) }).length)
    return null;
  return JSON.stringify({ ...kept, metadata: told });
}
