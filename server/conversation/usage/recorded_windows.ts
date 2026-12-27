/**
 * The merged usage of every machine, held for each window that a page opened. Only `ask` starts a
 * scan. A read never does, so a change signal cannot scan transcripts. The answers are kept in
 * memory: after a restart a window is unknown until a page opens or refreshes it.
 */
import type { Machine } from '../../machines/contracts.ts';
import { UsageRefreshRun } from '../backend_usage/refresh_run.ts';
import { MAX_RECORDED_WINDOWS, RECORDED_WINDOW_FRESH_MS } from './configuration.ts';
import type { RecordedUsage, RecordedUsageMachine, UsageSummary } from './contracts.ts';
import { mergeUsageSummaries, type MachineUsage } from './usageMerge.ts';

interface MachineRead {
  readonly run: UsageRefreshRun<string>;
  /** The last totals that the machine gave for this window. */
  summary: UsageSummary | null;
  /** Why its newest read failed. Null after a success. */
  failure: string | null;
  /** When its newest read succeeded. Null after a failure, so the next open asks again. */
  fresh_since: number | null;
}
interface HeldWindow {
  readonly machines: Map<string, MachineRead>;
  revision: number;
}

/** One name for a window, whatever the order and the encoding of its query fields. */
export function recorded_window_id(query: string | Readonly<Record<string, string>>): string {
  const fields = new URLSearchParams(query);
  fields.sort();
  return fields.toString();
}

export class RecordedUsageWindows {
  readonly #windows = new Map<string, HeldWindow>();
  readonly #now: () => number;
  /** Counts across windows, so a window that is dropped and opened again gets a new revision. */
  #revision = 0;
  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Ask each machine for a window. A machine that still reads it is not asked twice. Without
   * `refresh`, neither is a machine that answered a short time ago.
   */
  async ask(
    window_id: string,
    machine_ids: readonly string[],
    options: {
      readonly refresh: boolean;
      read(machine_id: string): Promise<UsageSummary>;
      announce(): void;
    },
  ): Promise<void> {
    const held = this.#hold(window_id);
    await Promise.all(
      machine_ids.map((machine_id) => {
        let machine = held.machines.get(machine_id);
        if (machine === undefined) {
          machine = {
            run: new UsageRefreshRun((id) => id),
            summary: null,
            failure: null,
            fresh_since: null,
          };
          held.machines.set(machine_id, machine);
        }
        const { fresh_since } = machine;
        if (
          !options.refresh &&
          fresh_since !== null &&
          this.#now() - fresh_since < RECORDED_WINDOW_FRESH_MS
        )
          return;
        return machine.run.start(
          [machine_id],
          async () => {
            try {
              machine.summary = await options.read(machine_id);
              machine.failure = null;
              machine.fresh_since = this.#now();
            } catch (error) {
              machine.failure = error instanceof Error ? error.message : String(error);
              machine.fresh_since = null;
              throw error;
            }
          },
          () => {
            held.revision = ++this.#revision;
            options.announce();
          },
        );
      }),
    );
  }

  /** Null: the window is not held. No page opened it since the server started, or it was dropped. */
  revision(window_id: string): number | null {
    return this.#touch(window_id)?.revision ?? null;
  }

  view(window_id: string, machines: readonly Machine[]): RecordedUsage {
    const held = this.#touch(window_id);
    if (held === undefined) return { held: false, summary: null, machines: [] };
    const answered = machines.flatMap(({ machine_id, name, is_home }): MachineUsage[] => {
      const summary = held.machines.get(machine_id)?.summary;
      return summary ? [{ machineId: machine_id, name, isHome: is_home, summary }] : [];
    });
    return {
      held: true,
      summary: mergeUsageSummaries(answered),
      machines: machines.map((machine) =>
        machine_view(machine, held.machines.get(machine.machine_id)),
      ),
    };
  }

  #touch(window_id: string): HeldWindow | undefined {
    const held = this.#windows.get(window_id);
    if (held === undefined) return undefined;
    this.#windows.delete(window_id);
    this.#windows.set(window_id, held);
    return held;
  }
  #hold(window_id: string): HeldWindow {
    let held = this.#touch(window_id);
    if (held === undefined) {
      held = { machines: new Map(), revision: ++this.#revision };
      this.#windows.set(window_id, held);
      if (this.#windows.size > MAX_RECORDED_WINDOWS)
        this.#windows.delete(this.#windows.keys().next().value!);
    }
    return held;
  }
}

function machine_view(
  { machine_id, name, is_home }: Machine,
  read: MachineRead | undefined,
): RecordedUsageMachine {
  const checking = (read?.run.view().pending.size ?? 0) > 0;
  const shown = (state: RecordedUsageMachine['state'], notice: string | null) => ({
    machine_id,
    name,
    is_home,
    state,
    checking,
    reason: read?.failure ?? null,
    notice,
  });
  if (read === undefined)
    return shown(
      'missing',
      `${name} is not in these totals. It joined after they were read. Refresh to add it.`,
    );
  if (read.failure !== null)
    return read.summary === null
      ? shown('missing', `${name} is not in these totals. ${read.failure}`)
      : shown('saved', `${name} could not refresh. ${read.failure} Showing its saved totals.`);
  if (read.summary !== null) return shown('included', null);
  return shown(
    'reading',
    `${name} is not in these totals yet. Its usage is still being read. A first read can take several minutes.`,
  );
}
