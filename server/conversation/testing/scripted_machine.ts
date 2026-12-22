/** The machine side for scripted agents: run identity, retained runs and the event inbox. */
import { randomUUID } from 'node:crypto';
import {
  AgentMessageDelta,
  ModelThinkingHappened,
  RetainedBackendRun,
  ToolCallProgress,
} from '../backends/contracts.ts';
import type {
  BackendChild,
  BackendChildFactory,
  BackendEventSink,
  ChildReference,
  RetainedBackendChildFactory,
  TurnToken,
} from '../backends/contracts.ts';
import { cleanup_result } from '../../worker_supervision/inspection.ts';
import { own_settlement } from '../runtime/state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

interface ScriptedRun {
  readonly child: BackendChild;
  readonly reference: ChildReference;
  turn: TurnToken;
  stopped: boolean;
}

const EXECUTOR_INCARNATION = '11111111-1111-4111-8111-111111111111';

export class ScriptedMachine {
  core: SqliteProcessConversationSystem | null = null;
  /** The latest run of each conversation. */
  readonly #runs = new Map<string, ScriptedRun>();
  readonly #inboxes = new Map<string, Promise<void>>();

  factory(create: BackendChildFactory): RetainedBackendChildFactory {
    return Object.assign(
      (options: Parameters<BackendChildFactory>[0]) => {
        const conversation_id = options.resolved_start.conversation_id;
        const reference = {
          executor_incarnation: EXECUTOR_INCARNATION,
          child_id: randomUUID(),
          conversation_id,
        };
        const child = create({
          ...options,
          event_sink: this.#sink(reference, options.event_sink),
        });
        const run = {
          child,
          reference,
          turn: { conversation_id, turn_number: 0 },
          stopped: false,
        };
        const write_prompt = child.write_prompt.bind(child);
        const stop = child.stop.bind(child);
        const detach = child.detach.bind(child);
        Object.assign(child, {
          reference,
          write_prompt: (...args: Parameters<BackendChild['write_prompt']>) => {
            run.turn = args[0];
            return write_prompt(...args);
          },
          stop: async (...args: Parameters<BackendChild['stop']>) => {
            await stop(...args);
            run.stopped = true;
          },
          // The scripted process ends when the core leaves it.
          detach: async (...args: Parameters<BackendChild['detach']>) => {
            await detach(...args);
            run.stopped = true;
          },
        } satisfies Partial<BackendChild>);
        this.#runs.set(conversation_id, run);
        return child;
      },
      {
        recover: (reference: ChildReference) => this.#run(reference)?.child ?? null,
        retained_runs: () =>
          [...this.#runs.values()].map(
            (run) =>
              new RetainedBackendRun({
                reference: run.reference,
                turn: run.turn,
                delivery_uncertain: false,
                retirement_confirmed: run.stopped,
                incarnation_current: true,
              }),
          ),
      },
    );
  }

  #run(reference: ChildReference): ScriptedRun | null {
    const run = this.#runs.get(reference.conversation_id);
    return run?.reference.child_id === reference.child_id ? run : null;
  }

  /** Set the core and prove a Worker's end from the scripted stop, as machine code does. */
  attach(core: SqliteProcessConversationSystem): void {
    this.core = core;
    core.configure_worker_cleanup_recheck(async (source) => {
      const run = this.#run(source);
      return cleanup_result(
        run === null || run.stopped,
        run === null || run.stopped ? 'The scripted agent ended' : 'The scripted agent still runs',
      );
    });
  }

  /** Live frames use the agent's own sink. The core takes saved events in order, as the inbox does. */
  #sink(reference: ChildReference, live: BackendEventSink): BackendEventSink {
    const id = reference.conversation_id;
    return {
      report: async (turn, event) => {
        if (
          event instanceof AgentMessageDelta ||
          event instanceof ModelThinkingHappened ||
          event instanceof ToolCallProgress
        )
          return live.report(turn, event);
        const core = this.core;
        if (core === null) throw new Error('The scripted machine has no conversation core');
        const state = core.shutting_down ? null : core.conversation_state(id);
        if (state === null) return;
        const taken = (this.#inboxes.get(id) ?? Promise.resolve()).then(async () => {
          const run = this.#run(reference);
          if (core.shutting_down || run === null || run.stopped) return;
          try {
            await core.take_backend_event(turn, event, { conversation_id: id });
          } catch (error) {
            if (!core.shutting_down)
              console.error(`conversation ${id} could not take a scripted event`, error);
          }
        });
        this.#inboxes.set(id, taken);
        void own_settlement(state, taken);
      },
    };
  }
}
