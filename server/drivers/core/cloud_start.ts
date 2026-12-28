import type { CredentialRequestRowBody } from '../../shared/conversationView.ts';
import type { CloudStart } from '../../shared/cloudStarts.ts';

/** How the home starts a cloud task with a key of the Project. The key never leaves the home. */
export interface HomeCloudStart {
  /** The words of the card that asks a person for the key. */
  readonly key: Pick<CredentialRequestRowBody, 'provider' | 'use' | 'help' | 'help_url'> & {
    readonly fields: readonly string[];
  };
  /** One try. Each start that works makes a new task. */
  start(
    key: Readonly<Record<string, string>>,
    text: string,
    fetch: typeof globalThis.fetch,
  ): Promise<Exclude<CloudStart, { state: 'waits' }>>;
}
