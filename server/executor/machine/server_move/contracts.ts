import type {
  ServerMoveInstruction,
  ServerMoveLeftOut,
  ServerMovePackage,
} from '../../../server_move/contracts.ts';

export interface ServerMoveInstallation {
  readonly root: string;
  readonly service: string;
  readonly executor_link: string | null;
}
export interface ServerMoveRunRecord {
  readonly instruction: ServerMoveInstruction & { readonly package: ServerMovePackage };
  readonly old_address: string;
  readonly installation: ServerMoveInstallation | null;
  readonly checked_at_ms: number | null;
  readonly left_out?: ServerMoveLeftOut;
  /** The old server answered commit: true. From here the run never removes the new server. */
  readonly committed: boolean;
}
export class ServerMoveFailure extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ServerMoveFailure';
  }
}
