/**
 * The one Restart and retry of a Ticket's Worker, or the Rerun of its command. The Ticket page owns it and hands it to its
 * conversation through context, so the red line and the chat's "Not delivered" line press the
 * same action and show the same busy state.
 */
import { getContext, setContext } from "svelte";
import { mutateJsonAndWaitForScreen } from "./mutate";
import type { RestartRequest } from "./workerError";

const KEY = Symbol("worker restart");

export class WorkerRestart {
  busy = $state(false);
  error = $state<unknown>(null);
  constructor(
    private readonly ticketId: () => string,
    /** Whether the Worker waits for a restart now: its step errored, and it was not a command's. */
    readonly needed: () => boolean
  ) {}

  async restart(request: RestartRequest = {}): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      await mutateJsonAndWaitForScreen(`/api/tickets/${encodeURIComponent(this.ticketId())}/restart-worker`, { method: "POST", body: request });
    } catch (error) {
      this.error = error;
    } finally {
      this.busy = false;
    }
  }
}

export function provideWorkerRestart(restart: WorkerRestart): void {
  setContext(KEY, restart);
}

/** The restart of the Ticket whose conversation this is, or undefined outside a Ticket page. */
export function workerRestart(): WorkerRestart | undefined {
  return getContext<WorkerRestart | undefined>(KEY);
}
