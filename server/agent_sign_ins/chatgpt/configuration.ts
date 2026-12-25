/** The addresses of "Sign in with ChatGPT" for open source apps. A test puts a stand-in here. */
export const OPENAI = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  keys: 'https://auth.openai.com/.well-known/jwks.json',
  api: 'https://api.openai.com/v1',
};
export type OpenAiAddresses = typeof OPENAI;
/** The client of a person who signs in the first time. OpenAI then issues an own client. */
export const NEW_CLIENT = 'dynamic_agent_client';
export const AGENT_NAME = 'Panels';
/** Nothing listens here. The person copies the address, because the home can be another computer. */
export const RETURN_ADDRESS = 'http://127.0.0.1:1455/auth/callback';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
/** Used only if OpenAI does not say when it renews a token. */
export const RENEW_BEFORE_END_MS = 6 * 60_000;
export const REQUEST_MS = 30_000;
/** After these answers the lasting sign-in is used up, and a new try cannot help. */
export const USED_UP_CODES = [
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
  'invalid_client',
];
