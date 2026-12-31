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

const COPIED = 'mcp-key:';
/** A server that was copied from a computer has no person. These marks say which key it has. */
export const copied_person = (marks: readonly string[]): string =>
  COPIED + [...new Set(marks)].join(' ');
export const is_copied = (provider_account_id: string): boolean =>
  provider_account_id.startsWith(COPIED);
export const copied_marks = (provider_account_id: string | null): string[] =>
  provider_account_id !== null && is_copied(provider_account_id)
    ? provider_account_id.slice(COPIED.length).split(' ')
    : [];
