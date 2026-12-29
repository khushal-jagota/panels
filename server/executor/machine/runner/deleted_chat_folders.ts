/** Removes the private folder of a conversation after its Ticket or its Manager is deleted. */
import { lstat, rmdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import { remove_anchored } from '../../../ticket_workspaces/filesystem/safety.ts';
import { MAX_WORKSPACE_STATE_IDS } from '../configuration.ts';
import { failure_detail } from '../failure_detail.ts';
import type { ChatFolder } from '../login_folders/chat_folders.ts';
import { MANAGER_FOLDER, ticket_of_folder } from '../removal/owned.ts';
import type { MachineRunningChild } from './contracts.ts';

const QUESTION_INTERVAL_SECONDS = 60;

export interface PrivateChat extends ChatFolder {
  /** Ends what the program left running in the folder. It throws if that did not end. */
  stop(): Promise<void>;
}
export interface DeletedChatFoldersOptions {
  readonly chats: () => readonly PrivateChat[];
  readonly client: {
    workspace_states(
      ids: readonly string[],
      signal: AbortSignal,
    ): Promise<{ readonly states: readonly Pick<WorkspaceState, 'ticket_id' | 'deleted'>[] }>;
    deleted_manager_ids(
      ids: readonly string[],
      signal: AbortSignal,
    ): Promise<readonly string[] | null>;
  };
  readonly children: () => readonly Pick<MachineRunningChild, 'reference'>[];
  readonly forget_answers: (conversation_id: string) => void;
  readonly warn: (message: string) => void;
}
export class DeletedChatFolders {
  private readonly options: DeletedChatFoldersOptions;
  private next_question = 0;
  private readonly warned = new Map<string, string>();
  constructor(options: DeletedChatFoldersOptions) {
    this.options = options;
  }
  private async deleted(owners: readonly string[], signal: AbortSignal): Promise<Set<string>> {
    const { client } = this.options;
    const deleted = new Set<string>();
    const ask = async (
      ids: string[],
      question: (batch: string[]) => Promise<readonly string[]>,
    ) => {
      for (let offset = 0; offset < ids.length; offset += MAX_WORKSPACE_STATE_IDS) {
        const answer = await question(ids.slice(offset, offset + MAX_WORKSPACE_STATE_IDS));
        signal.throwIfAborted();
        for (const id of answer) deleted.add(id);
      }
    };
    await ask(
      owners.filter((owner) => ticket_of_folder(owner) === owner),
      async (batch) =>
        (await client.workspace_states(batch, signal)).states
          .filter((state) => state.deleted)
          .map(({ ticket_id }) => ticket_id),
    );
    await ask(
      owners.filter((owner) => MANAGER_FOLDER.test(owner)),
      async (batch) => (await client.deleted_manager_ids(batch, signal)) ?? [],
    );
    return deleted;
  }
  async cleanup(signal: AbortSignal): Promise<void> {
    if (performance.now() / 1000 < this.next_question) return;
    this.next_question = performance.now() / 1000 + QUESTION_INTERVAL_SECONDS;
    const chats = this.options.chats();
    if (!chats.length) return;
    const deleted = await this.deleted([...new Set(chats.map(({ owner }) => owner))], signal);
    for (const chat of chats) if (deleted.has(chat.owner)) await this.remove(chat, signal);
  }
  private async remove(chat: PrivateChat, signal: AbortSignal): Promise<void> {
    const { path, owner, conversation_id } = chat;
    try {
      const { dev, ino } = await lstat(path);
      // An earlier removal can take long, so the first answer can be old.
      if (!(await this.deleted([owner], signal)).has(owner)) return;
      const runs_here = () =>
        this.options
          .children()
          .some(({ reference }) => reference.conversation_id === conversation_id);
      if (runs_here()) return;
      await chat.stop();
      if (runs_here()) return;
      await remove_anchored(path, signal, { dev, ino });
      this.options.forget_answers(conversation_id);
      // It stays while it holds another conversation.
      await rmdir(dirname(path)).catch(() => {});
      this.warned.delete(path);
    } catch (error) {
      signal.throwIfAborted();
      const reason = failure_detail(error);
      if (this.warned.get(path) === reason) return;
      this.warned.set(path, reason);
      this.options.warn(`Could not remove the folder of a deleted conversation ${path}: ${reason}`);
    }
  }
}
