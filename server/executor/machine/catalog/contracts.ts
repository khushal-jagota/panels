import type { BackendSnapshotSource } from '../../../conversation/snapshot/contracts.ts';
import type { BackendSnapshot } from '../../wire.generated.ts';
import type { AddedAccount } from '../login_folders/index.ts';
import type { SignOutResult } from '../login_folders/sign_out.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
export interface MachineCatalogDependencies {
  readonly snapshots: BackendSnapshotSource;
  /** The cards of an account that a request names. */
  account_snapshots?(backend: string, account_id: string): BackendSnapshotSource;
  launched?(backend: string): void;
  backend_request?(
    request: import('../../wire.generated.ts').BackendRequest,
    signal: AbortSignal,
  ): Promise<import('../../wire.generated.ts').JsonObject>;
  /** Ends each process of an added account that leaves, and forgets the account. */
  end_account?(account: AddedAccount): Promise<void>;
  sign_out_account?(account: AddedAccount): Promise<SignOutResult>;
  readonly backend_ids: readonly string[];
  /** Cancel current provider probes without sealing later reads. */
  cancel_sources?(reason: unknown): Promise<void>;
  /** Seal and join actual provider probes; retry a failed native close on a later call. */
  stop_sources(options: StopOptions): Promise<void>;
  on_failure(error: Error): void;
}
export type CatalogAction =
  | {
      operation: 'encode';
      command_id: string;
      snapshot: BackendSnapshot | null;
      backend_result?: import('../../wire.generated.ts').JsonObject;
    }
  | { operation: 'open'; result: number }
  | { operation: 'close_result'; result: number }
  | { operation: 'read'; reader: number }
  | { operation: 'close_reader'; reader: number };
export type CatalogWorkerRequest = { id: number; action: CatalogAction } | { stop: true };
export type CatalogWorkerReply = { id: number; value?: unknown; error?: string };
export interface CatalogResultDescriptor {
  result: number;
  byte_count: number;
}
export interface CatalogReaderDescriptor {
  reader: number;
  byte_count: number;
}
