import { is_record } from '../../core/records.ts';
import { same_form } from '../../shared/contact_addresses.ts';
import { profile, send_as } from '../messages/gmail/paths.ts';

type Account =
  | {
      service: 'gmail';
      read: (request: {
        method: 'GET';
        endpoint: string;
        query: { fields: string };
      }) => Promise<unknown>;
    }
  | { service: 'whatsapp'; number: string }
  | { service: 'imessage' };

type Person = {
  entered: readonly string[];
  /** Current connected accounts with People turned on for this person. */
  approved: readonly Account[];
};

async function account_addresses(account: Account): Promise<string[]> {
  if (account.service === 'imessage') return [];
  if (account.service === 'whatsapp')
    return same_form(account.number).kind === 'phone' ? [account.number] : [];
  const [user, aliases] = await Promise.all([
    account.read({ method: 'GET', endpoint: profile, query: { fields: 'emailAddress' } }),
    account.read(send_as),
  ]);
  const mail: string[] = [];
  function add(value: unknown) {
    if (typeof value === 'string' && same_form(value).kind === 'mail') mail.push(value);
  }
  if (is_record(user)) add(user.emailAddress);
  if (is_record(aliases) && Array.isArray(aliases.sendAs)) {
    for (const alias of aliases.sendAs) {
      if (is_record(alias) && alias.verificationStatus === 'accepted') add(alias.sendAsEmail);
    }
  }
  return mail;
}

function address_keys(addresses: readonly string[]) {
  const keys = new Set<string>();
  for (const address of addresses) {
    const form = same_form(address);
    if ('key' in form) keys.add(form.key);
  }
  return keys;
}

export async function own_addresses(person: Person) {
  const accounts = await Promise.all(person.approved.map(account_addresses));
  return [...address_keys([...person.entered, ...accounts.flat()])];
}

export function other_addresses(addresses: readonly string[], own: readonly string[]) {
  const others = address_keys(addresses);
  for (const key of address_keys(own)) others.delete(key);
  return others;
}
