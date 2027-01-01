/**
 * In-memory, single-use token inbox for direct secret delivery from a machine to the home when the
 * User presses Copy or Bring on a discovered MCP connection.
 *
 * Secrets never touch the command mailbox, journal, outbox, database, or logs.
 */
import { randomBytes } from 'node:crypto';
import type { ConnectionCopySecretPayload } from './found_contracts.ts';

interface PendingCopy {
  readonly machine_id: string;
  readonly id: string;
  readonly revision: string;
  readonly expires_at: number;
  readonly resolve: (payload: ConnectionCopySecretPayload) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 20_000;

export class ConnectionCopyInbox {
  private readonly pending = new Map<string, PendingCopy>();

  /** Create a single-use token and a Promise waiting for direct delivery from `machine_id`. */
  open(
    machine_id: string,
    id: string,
    revision: string,
    timeout_ms = DEFAULT_TIMEOUT_MS,
  ): {
    readonly token: string;
    readonly wait: Promise<ConnectionCopySecretPayload>;
    cancel(): void;
  } {
    const token = randomBytes(24).toString('base64url');
    let resolve_fn!: (payload: ConnectionCopySecretPayload) => void;
    let reject_fn!: (error: Error) => void;
    const wait = new Promise<ConnectionCopySecretPayload>((resolve, reject) => {
      resolve_fn = resolve;
      reject_fn = reject;
    });
    const timer = setTimeout(() => {
      const entry = this.pending.get(token);
      if (!entry) return;
      this.pending.delete(token);
      entry.reject(new Error('Try again.'));
    }, timeout_ms);
    timer.unref?.();

    this.pending.set(token, {
      machine_id,
      id,
      revision,
      expires_at: Date.now() + timeout_ms,
      resolve: resolve_fn,
      reject: reject_fn,
      timer,
    });

    return {
      token,
      wait,
      cancel: () => {
        const entry = this.pending.get(token);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(token);
      },
    };
  }

  /** Deliver a secret payload directly from an authenticated machine. Returns true if accepted. */
  deliver(machine_id: string, payload: ConnectionCopySecretPayload): boolean {
    const entry = this.pending.get(payload.copy_token);
    if (!entry) return false;
    if (
      entry.machine_id !== machine_id ||
      entry.id !== payload.id ||
      entry.revision !== payload.revision ||
      Date.now() > entry.expires_at
    ) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pending.delete(payload.copy_token);
    entry.resolve(payload);
    return true;
  }
}
