import { randomUUID } from 'node:crypto';
import type { BackendHttpRuntime, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import { decode_machine_update } from '../../conversation/snapshot/machine.ts';
import { checks_for_updates } from '../../conversation/snapshot/logic/install.ts';
import { refresh_changed_provider } from '../../conversation/snapshot/refresh.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import { UpdateConflict, type FileUpdateAttemptStore } from './attempts.ts';
import type { MachineUpdateState, UpdateAttempt } from './contracts.ts';
import type { AgentProgramReport } from './view_contracts.d.ts';

type Program = {
  key: BackendInstanceId;
  id: string;
  state: AgentProgramReport['programs'][number]['state'] | 'check' | 'absent' | 'refresh';
  /** Why the update failed, or what the person can still do after it. An older release saved no reason. */
  step?: string;
};
type Computer = { machine_id: string; programs?: Program[] };

const results = {
  updated: 'Updated',
  models_failed: 'Updated, but the model list did not refresh',
  unchanged: 'No change',
  failed: 'Could not update',
  manual: 'You update this program',
  waiting: 'After active work ends',
  updating: 'Updating…',
  cancelled: 'Cancelled',
};
const done = new Set(['done'] as const);
const unfinished = (p: Program) =>
  p.state === 'check' || p.state === 'refresh' || p.state === 'waiting' || p.state === 'updating';
const pending = (c: Computer) => !c.programs || c.programs.some(unfinished);
function computers(attempt: UpdateAttempt): Computer[] | undefined {
  return attempt.extra.agent_programs as Computer[] | undefined;
}

export function program_targets(machines: readonly MachineUpdateState[]): Computer[] {
  return machines.map(({ machine_id }) => ({ machine_id }));
}

/** The confirmed attempt remembers the computers even when their machine code did not change.
 * Only the home that passed its health check can send a program request. */
export class AgentProgramUpdates {
  private readonly busy = new Set<string>();
  private readonly store: FileUpdateAttemptStore;
  private readonly backends: BackendHttpRuntime;
  private readonly inherited?: string;

  constructor(store: FileUpdateAttemptStore, backends: BackendHttpRuntime) {
    this.store = store;
    this.backends = backends;
    // The previous release recorded confirmation before it knew about program updates.
    const attempt = store.read();
    if (attempt?.state === 'installing' && attempt.extra.confirmation)
      this.inherited = attempt.attempt_id;
  }

  report(
    attempt: UpdateAttempt | null,
    machines: readonly MachineUpdateState[],
  ): AgentProgramReport[] {
    if (attempt?.state !== 'done') return [];
    return (computers(attempt) ?? []).flatMap((computer): AgentProgramReport[] => {
      const machine = machines.find((m) => m.machine_id === computer.machine_id);
      if (!machine) return [];
      const programs = (computer.programs ?? []).flatMap((p): AgentProgramReport['programs'] => {
        if (p.state === 'absent' || p.state === 'check' || !this.updates(p.key)) return [];
        const state = p.state === 'refresh' ? 'updating' : p.state;
        return [
          {
            backend_key: p.key,
            name: this.backends.driver_of(p.key)?.client.label ?? p.key,
            state,
            result: results[state],
            ...(p.step ? { step: p.step } : {}),
            ...(state === 'failed' || state === 'models_failed' ? { retry_id: p.id } : {}),
          },
        ];
      });
      const state = !pending(computer)
        ? 'done'
        : !machine.present
          ? 'away'
          : machine.state !== 'current'
            ? 'machine'
            : 'checking';
      const note =
        state === 'away'
          ? 'Offline. Updates resume when this computer reconnects.'
          : state === 'machine'
            ? 'After Regular Staff updates on this computer.'
            : state === 'checking'
              ? 'Checking installed programs…'
              : !programs.length
                ? 'No agent programs installed.'
                : undefined;
      return [{ machine_id: machine.machine_id, name: machine.name, state, note, programs }];
    });
  }

  retry(attempt_id: string, id: string) {
    this.store.change(attempt_id, done, (attempt) => {
      const program = computers(attempt)
        ?.flatMap((m) => m.programs ?? [])
        .find((p) => p.id === id);
      if (program?.state !== 'failed' && program?.state !== 'models_failed')
        throw new UpdateConflict('This program no longer needs a retry.');
      program.state = program.state === 'models_failed' ? 'refresh' : 'check';
      program.id = randomUUID();
      delete program.step;
      return attempt;
    });
  }

  advance(
    attempt: UpdateAttempt | null,
    home: string | null,
    machines: () => readonly MachineUpdateState[],
    signal: AbortSignal,
    track: (task: Promise<void>) => void,
  ) {
    if (attempt?.state !== 'done' || attempt.to_sha !== home) return false;
    let targets = computers(attempt);
    if (!targets && this.inherited === attempt.attempt_id) {
      targets = program_targets(machines());
      this.store.change(attempt.attempt_id, done, (current) => ({
        ...current,
        extra: { ...current.extra, agent_programs: targets },
      }));
    }
    if (!targets?.some(pending)) return false;
    const available = machines();
    for (const computer of targets) {
      const id = computer.machine_id;
      if (this.busy.has(id) || !pending(computer)) continue;
      const machine = available.find((m) => m.machine_id === id);
      if (!machine?.present || machine.changed || machine.state !== 'current') continue;
      this.busy.add(id);
      track(
        this.run(attempt.attempt_id, computer, signal)
          .catch((error) => {
            if (!signal.aborted && !(error instanceof UpdateConflict))
              console.warn('Could not save agent program progress.');
          })
          .finally(() => this.busy.delete(id)),
      );
    }
    return true;
  }

  /** The agents in the clouds of their makers have no program of their own on a computer. */
  private updates(key: BackendInstanceId): boolean {
    const driver = this.backends.driver_of(key);
    return !driver || checks_for_updates(driver);
  }

  private check(
    id: string,
    key: BackendInstanceId,
    card: BackendSnapshot,
  ): Pick<Program, 'state' | 'step'> {
    if (this.backends.backend_state?.read_card(key, id, key).refresh_failure)
      return { state: 'failed', step: 'The computer could not read the installed version.' };
    if (!card.installed) return { state: 'absent' };
    const advisory = card.update_advisory;
    if (!advisory?.update_command)
      return card.advisory_failed || card.advisory_pending
        ? { state: 'failed', step: 'The computer could not look for a new version.' }
        : { state: 'manual' };
    // Some tools can check for a release only by running their updater.
    if (advisory.latest_version && card.version && !advisory.update_available)
      return { state: 'unchanged' };
    return { state: 'updating' };
  }

  private async run(attempt_id: string, computer: Computer, signal: AbortSignal) {
    const id = computer.machine_id;
    const save = (next: Program[]) => {
      signal.throwIfAborted();
      this.store.change(attempt_id, done, (attempt) => {
        const target = computers(attempt)!.find((m) => m.machine_id === id)!;
        // A retry can arrive for another program while this machine works.
        if (!target.programs) target.programs = next;
        else
          for (const change of next) {
            const item = target.programs.find((p) => p.id === change.id);
            if (item) Object.assign(item, { state: change.state, step: change.step });
          }
        return attempt;
      });
    };
    const catalog = this.backends.machine_catalog(id);
    const controls = this.backends.machine_backends?.(id);
    if (!catalog || !controls?.available) return;
    if (!computer.programs) {
      computer.programs = this.backends.backend_ids
        .filter((key) => this.updates(key))
        .map((key) => ({ key, id: randomUUID(), state: 'check' }));
      save(computer.programs);
    }
    const absent: Program[] = [];
    for (const program of computer.programs) {
      if (!unfinished(program)) continue;
      if (signal.aborted || !controls.available || this.store.read()?.attempt_id !== attempt_id)
        return;
      const { key, state } = program;
      const request = {
        backend_key: key,
        operation: 'update_backend' as const,
        update_id: program.id,
        allow_queue: true,
      };
      try {
        if (state !== 'refresh') {
          let result;
          if (state !== 'check') {
            const reply = await controls.request(
              { backend_key: key, update_id: program.id, operation: 'capabilities' },
              { signal },
            );
            if (reply.update) result = decode_machine_update(reply.update);
          }
          if (!result) {
            const card = await catalog.snapshot(key, {
              account_id: key,
              refresh: true,
              discover_update_advisory: true,
              signal,
            });
            if (
              !controls.available ||
              signal.aborted ||
              this.store.read()?.attempt_id !== attempt_id
            )
              return;
            Object.assign(program, this.check(id, key, card));
            if (program.state === 'updating') {
              // Save the job number before a restart can separate the request from its answer.
              if (state === 'check') save([program]);
              result = decode_machine_update(await controls.request(request, { signal }));
            }
          }
          if (result) {
            program.step = result.outcome === 'failed' ? result.detail : result.person_copy;
            program.state =
              result.outcome === 'queued'
                ? result.workers
                  ? 'waiting'
                  : 'updating'
                : result.outcome === 'succeeded'
                  ? 'refresh'
                  : result.outcome;
          }
        }
        if (program.state === 'refresh') {
          await refresh_changed_provider(this.backends, id, request, {}, signal);
          program.state = this.backends.backend_state?.read_card(key, id, key).refresh_failure
            ? 'models_failed'
            : 'updated';
        }
      } catch {
        if (signal.aborted || !controls.available) return;
        program.state = program.state === 'refresh' ? 'models_failed' : 'failed';
        if (program.state === 'failed')
          program.step = 'The connection to the computer stopped before the update finished.';
      }
      if (program.state === 'absent') absent.push(program);
      else if (state !== program.state) save([program]);
    }
    if (absent.length) save(absent);
  }
}
