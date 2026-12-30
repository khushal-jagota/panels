import type { AccountSnapshotSource } from '../snapshot/contracts.ts';
import type { ExecutorIdentity } from '../../execution_identity.ts';
export interface RemoteCatalogSource extends AccountSnapshotSource {
  reading?(backend_key: string, account_id: string): boolean;
  readonly identity: ExecutorIdentity | null;
  readonly ready: boolean;
  owns_conversation(conversation_id: string): boolean;
}
