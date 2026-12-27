/**
 * Whose account the service says this is. The connector fills in a made-up value when the service
 * does not say, and that value is equal for two different accounts.
 */
export function own_account_id(login: {
  service: string;
  authType: string;
  providerAccountId: string | null;
}): string | null {
  const id = login.providerAccountId;
  if (!id) return null;
  const made_up = [login.authType, login.service, 'default', 'unknown'];
  return made_up.includes(id) || id === `${login.service}:${login.authType}` ? null : id;
}
