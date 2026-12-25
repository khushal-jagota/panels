import type { AccountSnapshotSource } from '../snapshot/contracts.ts';
import type { ExecutorIdentity } from '../../execution_identity.ts';
export interface RemoteCatalogSource extends AccountSnapshotSource {
  readonly identity: ExecutorIdentity | null;
  readonly ready: boolean;
  owns_conversation(conversation_id: string): boolean;
}
