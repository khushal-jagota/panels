/** The private folders that a program has for single conversations. */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import type { StartRun } from '../../wire.generated.ts';
import { child_owner, workspace_ticket_id } from '../runner/logic/child_owner.ts';
import { ACCOUNT_ID, LOGIN_FOLDERS, missing, own_folder, type AddedAccount } from './index.ts';

/** Below the executor root, for the first account of each program. */
export const CHAT_FOLDERS = 'agent-chats';
/** In the login folder of an added account, so it goes with the account. */
const CHATS_OF_ACCOUNT = 'regular-staff-chats';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface ChatFolder {
  /** The Ticket or the Manager that must be deleted first. Another name is never deleted. */
  readonly owner: string;
  readonly conversation_id: string;
  readonly path: string;
}
export type ChatAccount = Pick<AddedAccount, 'program'> & { readonly account_id?: string };

const root_of = ({ program, account_id }: ChatAccount) =>
  account_id === undefined
    ? [CHAT_FOLDERS, program]
    : [LOGIN_FOLDERS, program, account_id, CHATS_OF_ACCOUNT];

function owner_name(start: ResolvedConversationStart): string {
  const owner = child_owner(start as unknown as StartRun['resolved_start']);
  const ticket_id = workspace_ticket_id(owner);
  if (ticket_id !== null) return ticket_id;
  return owner.kind === 'manager' ? owner.id : owner.kind;
}
export function make_chat_folder(
  executor_root: string,
  account: ChatAccount,
  start: ResolvedConversationStart,
): string {
  const own = [owner_name(start), start.conversation_id];
  if (!own.every((name) => NAME.test(name))) throw new Error('The conversation ID is not valid.');
  return own_folder(executor_root, [...root_of(account), ...own], { make: true })!;
}
export function chat_folders(executor_root: string, account: ChatAccount): ChatFolder[] {
  if (![account.program, account.account_id ?? account.program].every((id) => ACCOUNT_ID.test(id)))
    return [];
  const folders = (names: readonly string[]) => {
    const folder = own_folder(executor_root, names, { make: false });
    if (folder === null) return [];
    try {
      return readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && NAME.test(entry.name))
        .map(({ name }) => ({ name, path: join(folder, name) }));
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  };
  const root = root_of(account);
  return folders(root).flatMap(({ name: owner }) =>
    folders([...root, owner]).map(({ name, path }) => ({ owner, conversation_id: name, path })),
  );
}
