/**
 * Reserve one live ask before native I/O, then save its exact application fate. A reserved ask
 * takes no second answer, and it stays open for every screen and alert until its answer is accepted.
 */
import { randomUUID } from 'node:crypto';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import { PermissionAnswerWriteFailed, UserInputAnswerWriteFailed } from '../backends/contracts.ts';
import type { BackendChild, TurnToken } from '../backends/contracts.ts';
import { log_backend_failure } from '../backends/failure_summary.ts';
import { AnswerFate, UserInputAction } from '../contracts.ts';
import {
  DangerousModeReleasedEventPayload,
  PermissionAskedEventPayload,
  PermissionAnsweredEventPayload,
  UserInputAnsweredEventPayload,
} from '../events.ts';
import { ONLY_THE_USER_QUESTION } from '../events.ts';
import type { AutomaticAnswer, UserInputAnswer, UserInputQuestion } from '../events.ts';
import { without } from '../logic/backend_events.ts';
import { ordered_user_input_answers } from '../logic/user_input.ts';
import { dangerous_mode_option_id } from '../logic/dangerous_mode.ts';
import type { RunningTurn } from '../record/contracts.ts';
import {
  LifecycleKind as K,
  LifecycleOperation as O,
  LifecycleStatus as S,
} from '../record/lifecycle.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { ConversationCoreOptions, RuntimeMutation } from './contracts.ts';
import { dangerous_mode_is_on, change_access_of_running_agents } from './access.ts';
import { field_mutation } from './save_attempt.ts';
import type { ConversationState } from './state.ts';
import { same_turn } from './state.ts';

interface PendingAnswer {
  readonly request_id: string;
  readonly provider_id: string;
  readonly request_operation: LifecycleFact['operation'];
  readonly answer_operation: LifecycleFact['operation'];
  readonly take: RuntimeMutation;
  restore(current: RunningTurn): RuntimeMutation;
  write(answer_id: string, token: TurnToken): Promise<AnswerFate>;
  write_failed(error: unknown): boolean;
  row(
    fate: AnswerFate,
    answer_id: string | null,
  ): PermissionAnsweredEventPayload | UserInputAnsweredEventPayload;
}
type AnswerRow = PermissionAnsweredEventPayload | UserInputAnsweredEventPayload;
const permission_content = (ask_id: string, option_id: string): string =>
  JSON.stringify(['permission', ask_id, option_id]);
const user_input_content = (request_id: string, answers: readonly UserInputAnswer[]): string =>
  JSON.stringify([
    'user_input',
    request_id,
    answers
      .map((answer) => [
        answer.question_id,
        answer.answers,
        ...(answer.attachments?.length ? [answer.attachments] : []),
      ])
      .sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
  ]);
const user_input_decline_content = (request_id: string): string =>
  JSON.stringify(['user_input_decline', request_id]);
const row_content = (row: AnswerRow): string =>
  row.kind === 'permission_answered'
    ? permission_content(row.ask_id, row.option_id)
    : row.user_input_action === UserInputAction.decline
      ? user_input_decline_content(row.request_id)
      : user_input_content(row.request_id, row.answers);
async function answer_once(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  operation_id: string | null,
  content: string,
  answer: () => Promise<AnswerFate>,
): Promise<AnswerFate> {
  if (operation_id === null) return answer();
  const different = () => new Error('operation_id already names a different answer');
  const running = state.answers_in_flight.get(operation_id);
  if (running) {
    if (running.content !== content) throw different();
    return running.fate;
  }
  const saved = host.options.store.answer_operation_outcome(
    state.record.conversation_id,
    operation_id,
  );
  if (saved) {
    const row = saved.payload as AnswerRow;
    if (row_content(row) !== content) throw different();
    return row.fate;
  }
  const fate = answer();
  state.answers_in_flight.set(operation_id, { content, fate });
  try {
    return await fate;
  } finally {
    state.answers_in_flight.delete(operation_id);
  }
}
export function answer_receipt(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  operation_id: string,
): AnswerFate | null {
  const saved = host.options.store.answer_operation_outcome(conversation_id, operation_id);
  return saved ? (saved.payload as AnswerRow).fate : null;
}
/** Mark whether an answer to this request is on its way. */
function answer_on_its_way(running: RunningTurn, request_id: string, on: boolean): RuntimeMutation {
  const rest = without(running.answering_request_ids, request_id);
  return field_mutation(running, 'answering_request_ids', on ? rest.add(request_id) : rest);
}
async function answer_request(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  select: (running: RunningTurn, child: BackendChild) => PendingAnswer | null,
): Promise<AnswerFate> {
  const reserved = await state.lock.run(async () => {
    const running = state.running_turn;
    const child = state.child;
    if (!running || !child) return null;
    const pending = select(running, child);
    if (!pending) return null;
    const request_fact: LifecycleFact = {
      kind: K.request,
      identity: pending.request_id,
      turn_number: running.token.turn_number,
      operation: pending.request_operation,
      status: S.answering,
      provider_identity: pending.provider_id,
    };
    const attempt = await host.begin_attempt(
      state,
      running.token,
      pending.answer_operation,
      pending.provider_id,
      [request_fact],
      [pending.take, answer_on_its_way(running, pending.request_id, true)],
    );
    return { pending, attempt, request_fact, token: running.token };
  });
  if (!reserved) return AnswerFate.refused;
  const { pending, attempt, request_fact, token } = reserved;
  let fate: AnswerFate;
  try {
    fate = await host.native_operation(() => pending.write(attempt.identity, token));
  } catch (error) {
    if (!pending.write_failed(error)) throw error;
    log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
    fate = AnswerFate.refused;
  }
  return state.lock.run(async () => {
    const running = state.running_turn;
    // The turn ended, or the question failed, while its answer was on the way.
    if (
      !running ||
      !same_turn(running.token, token) ||
      !running.answering_request_ids.has(pending.request_id)
    ) {
      if (fate === AnswerFate.refused) {
        await host.persist(state, () =>
          host.options.store.transition_lifecycle(state.record.conversation_id, [
            { ...attempt, status: S.refused },
          ]),
        );
        return fate;
      }
      // The backend took the answer first, so the answer keeps its row and receipt.
      // That already settled the request, so only the attempt is recorded here.
      host.note_written(
        state,
        await host.persist(state, () =>
          host.options.store.append_events(
            state.record.conversation_id,
            [pending.row(fate, fate === AnswerFate.saved ? attempt.identity : null)],
            { lifecycle: [{ ...attempt, status: S.accepted }] },
          ),
        ),
      );
      return fate;
    }
    if (fate === AnswerFate.refused) {
      await host.persist(
        state,
        () =>
          host.options.store.transition_lifecycle(state.record.conversation_id, [
            { ...attempt, status: S.refused },
            { ...request_fact, status: S.pending },
          ]),
        [pending.restore(running), answer_on_its_way(running, pending.request_id, false)],
      );
      return fate;
    }
    host.note_written(
      state,
      await host.persist(
        state,
        () =>
          host.options.store.append_events(
            state.record.conversation_id,
            [pending.row(fate, fate === AnswerFate.saved ? attempt.identity : null)],
            {
              lifecycle: [
                { ...attempt, status: S.accepted },
                { ...request_fact, status: fate === AnswerFate.saved ? S.answering : S.answered },
              ],
            },
          ),
        [answer_on_its_way(running, pending.request_id, false)],
      ),
    );
    return fate;
  });
}
export function answer_permission_ask(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  ask_id: string,
  option_id: string,
  operation_id: string | null = null,
  answered_by: AutomaticAnswer | null = null,
): Promise<AnswerFate> {
  if (answered_by !== 'dangerous_mode' && is_withheld_option(host, state, ask_id, option_id))
    return Promise.resolve(AnswerFate.refused);
  const select = permission_selector(ask_id, option_id, operation_id, answered_by);
  return answer_once(host, state, operation_id, permission_content(ask_id, option_id), () =>
    answer_request(host, state, (running, child) =>
      // Read here, under the conversation lock, just before the child is told. An automatic answer
      // never starts after the switch went off.
      answered_by === 'dangerous_mode' && !dangerous_mode_is_on(host)
        ? null
        : select(running, child),
    ),
  );
}
export async function answer_by_dangerous_mode(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  ask_id: string,
  option_id: string,
): Promise<void> {
  const answering = (async () => {
    let fate: AnswerFate = AnswerFate.refused;
    try {
      fate = await host.answer_permission_ask(conversation_id, ask_id, option_id, null, {
        answered_by: 'dangerous_mode',
      });
    } catch (error) {
      console.error(
        `dangerous mode answer failed conversation_id=${conversation_id} ask_id=${ask_id}`,
        error,
      );
    }
    if (fate === AnswerFate.refused) await host.release_dangerous_mode_ask(conversation_id, ask_id);
  })();
  host.dangerous_mode_answers.add(answering);
  try {
    await answering;
  } finally {
    host.dangerous_mode_answers.delete(answering);
  }
}
/** The no must reach the agent before its own time ends. */
const BEFORE_THE_LIMIT_SECONDS = 5;
/** Some agents wait only a short time and then take silence as a no. The card closes with them. */
export function close_ask_at_its_limit(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  { ask_id, options }: PermissionAskedEventPayload,
  seconds_waited = 0,
): void {
  const { conversation_id, backend_key } = state.record;
  const limit =
    host.options.backend_registry.require_live(backend_key).capabilities.turns
      .permissionAskLimitSeconds;
  const no = options.find(({ option_kind }) => option_kind === 'reject_once');
  if (limit === undefined || no === undefined) return;
  setTimeout(
    () => {
      if (host.shutting_down || !state.running_turn?.pending_permission_ask_ids.has(ask_id)) return;
      host
        .answer_permission_ask(conversation_id, ask_id, no.option_id, null, {
          answered_by: 'time_limit',
        })
        .catch((error: unknown) =>
          console.error(`conversation ${conversation_id}: an old ask did not close`, error),
        );
    },
    Math.max(0, limit - BEFORE_THE_LIMIT_SECONDS - seconds_waited) * 1000,
  ).unref();
}
export async function release_dangerous_mode_ask(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  ask_id: string,
): Promise<void> {
  const conversation_id = state.record.conversation_id;
  const store = host.options.store;
  await state.lock.run(async () => {
    if (!state.running_turn?.pending_permission_ask_ids.has(ask_id)) return;
    const asked = store.permission_ask(conversation_id, ask_id)?.payload;
    if (!(asked instanceof PermissionAskedEventPayload) || asked.dangerous_mode_option_id === null)
      return;
    if (store.dangerous_mode_released(conversation_id, ask_id)) return;
    host.note_written(
      state,
      await host.persist(state, () =>
        store.append_events(conversation_id, [new DangerousModeReleasedEventPayload({ ask_id })]),
      ),
    );
  });
}
export const SETTLE_SECONDS = 5;
async function settle_within(work: readonly Promise<void>[], seconds: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, seconds * 1000);
    timer.unref();
  });
  const logged = work.map((item) =>
    item.catch((error: unknown) => console.error('permission ask settle failed', error)),
  );
  try {
    await Promise.race([Promise.all(logged), bound]);
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Let answers already on their way finish first; an answer that misses the time bound counts as
 * sent and is never given back.
 */
export async function apply_program_access(
  host: SqliteProcessConversationSystem,
  seconds = SETTLE_SECONDS,
): Promise<Readonly<Record<string, number>>> {
  await settle_within([...host.dangerous_mode_answers], seconds);
  const { work, waits_for_next_message } = change_access_of_running_agents(host);
  await settle_within([...work, ...settle_waiting_asks(host)], seconds);
  return waits_for_next_message();
}
/** The switch can change, and a time limit can pass, while the home is off. */
export async function settle_permission_asks_after_restart(
  host: SqliteProcessConversationSystem,
): Promise<void> {
  await settle_within(settle_waiting_asks(host), SETTLE_SECONDS);
  for (const conversation_id of host.options.store.conversations_with_waiting_permission_asks()) {
    const state = host.conversation_state(conversation_id);
    for (const ask_id of state?.running_turn?.pending_permission_ask_ids ?? []) {
      const asked = host.options.store.permission_ask(conversation_id, ask_id);
      if (asked?.payload instanceof PermissionAskedEventPayload)
        close_ask_at_its_limit(
          host,
          state!,
          asked.payload,
          host.unix_time_now() - asked.created_at,
        );
    }
  }
}
function settle_waiting_asks(host: SqliteProcessConversationSystem): Promise<void>[] {
  const work: Promise<void>[] = [];
  for (const conversation_id of host.options.store.conversations_with_waiting_permission_asks()) {
    const state = host.conversation_state(conversation_id);
    const on = dangerous_mode_is_on(host);
    for (const ask_id of [...(state?.running_turn?.pending_permission_ask_ids ?? [])]) {
      if (!on) {
        work.push(host.release_dangerous_mode_ask(conversation_id, ask_id));
        continue;
      }
      const asked = host.options.store.permission_ask(conversation_id, ask_id)?.payload;
      if (!(asked instanceof PermissionAskedEventPayload)) continue;
      const option_id = dangerous_mode_option_id(asked);
      if (option_id !== null)
        work.push(answer_by_dangerous_mode(host, conversation_id, ask_id, option_id));
    }
  }
  return work;
}
function is_withheld_option(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  ask_id: string,
  option_id: string,
): boolean {
  const asked = host.options.store.permission_ask(state.record.conversation_id, ask_id)?.payload;
  return (
    asked instanceof PermissionAskedEventPayload &&
    asked.withheld_options.some((option) => option.option_id === option_id)
  );
}
function permission_selector(
  ask_id: string,
  option_id: string,
  operation_id: string | null,
  answered_by: AutomaticAnswer | null,
) {
  return (running: RunningTurn, child: BackendChild): PendingAnswer | null => {
    if (!running.pending_permission_ask_ids.has(ask_id)) return null;
    const provider_id = running.permission_provider_ids.get(ask_id)!;
    const remaining = new Set(running.pending_permission_ask_ids);
    remaining.delete(ask_id);
    return {
      request_id: ask_id,
      provider_id,
      request_operation: O.permission,
      answer_operation: O.permission_answer,
      take: field_mutation(running, 'pending_permission_ask_ids', remaining),
      restore: (current) =>
        field_mutation(
          current,
          'pending_permission_ask_ids',
          new Set([...current.pending_permission_ask_ids, ask_id]),
        ),
      write: (answer_id, turn_token) =>
        child.answer_permission_ask(provider_id, option_id, { answer_id, turn_token }),
      write_failed: (error) => error instanceof PermissionAnswerWriteFailed,
      row: (fate, answer_id) =>
        new PermissionAnsweredEventPayload({
          ask_id,
          option_id,
          fate,
          answer_id,
          operation_id,
          answered_by,
        }),
    };
  };
}
export function answer_user_input(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  request_id: string,
  answers: readonly UserInputAnswer[],
  operation_id: string | null = null,
  answered_by: Principal | null = null,
): Promise<AnswerFate> {
  return answer_once(host, state, operation_id, user_input_content(request_id, answers), () =>
    answer_request(
      host,
      state,
      user_input_selector(request_id, answers, operation_id, answered_by),
    ),
  );
}
function refuse_other_than_user(
  questions: readonly UserInputQuestion[],
  caller: Principal | null,
): void {
  if (
    caller?.kind !== 'owner' &&
    questions.some(({ question_id }) => question_id === ONLY_THE_USER_QUESTION)
  )
    throw new PlannerError('agent_forbidden', 'Only the User can answer this question', {
      principal_kind: caller?.kind,
    });
}
function user_input_selector(
  request_id: string,
  answers: readonly UserInputAnswer[],
  operation_id: string | null,
  answered_by: Principal | null,
) {
  return (running: RunningTurn, child: BackendChild): PendingAnswer | null => {
    const questions = running.pending_user_input_questions.get(request_id);
    if (!questions) return null;
    refuse_other_than_user(questions, answered_by);
    const ordered = ordered_user_input_answers(questions, answers);
    if (!ordered) return null;
    const provider_id = running.user_input_provider_ids.get(request_id)!;
    const remaining = new Map(running.pending_user_input_questions);
    remaining.delete(request_id);
    return {
      request_id,
      provider_id,
      request_operation: O.user_input,
      answer_operation: O.user_input_answer,
      take: field_mutation(running, 'pending_user_input_questions', remaining),
      restore: (current) =>
        field_mutation(
          current,
          'pending_user_input_questions',
          new Map([...current.pending_user_input_questions, [request_id, questions]]),
        ),
      write: (answer_id, turn_token) =>
        child.answer_user_input(provider_id, ordered, { answer_id, turn_token }),
      write_failed: (error) => error instanceof UserInputAnswerWriteFailed,
      row: (fate, answer_id) =>
        new UserInputAnsweredEventPayload({
          request_id,
          answers: ordered,
          fate,
          answer_id,
          operation_id,
          answered_by,
        }),
    };
  };
}
export function decline_user_input(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  request_id: string,
  operation_id: string | null = null,
  declined_by: Principal | null = null,
): Promise<AnswerFate> {
  return answer_once(host, state, operation_id, user_input_decline_content(request_id), () =>
    answer_request(host, state, user_input_decline_selector(request_id, operation_id, declined_by)),
  );
}
function user_input_decline_selector(
  request_id: string,
  operation_id: string | null,
  declined_by: Principal | null,
) {
  return (running: RunningTurn, child: BackendChild): PendingAnswer | null => {
    const questions = running.pending_user_input_questions.get(request_id);
    if (!questions) return null;
    refuse_other_than_user(questions, declined_by);
    // Only a live question that opted in may be declined. A forged decline on a request that
    // did not opt in is refused here, which leaves the question answerable.
    if (!running.pending_user_input_can_decline.has(request_id)) return null;
    const provider_id = running.user_input_provider_ids.get(request_id)!;
    const remaining = new Map(running.pending_user_input_questions);
    remaining.delete(request_id);
    return {
      request_id,
      provider_id,
      request_operation: O.user_input,
      answer_operation: O.user_input_answer,
      take: field_mutation(running, 'pending_user_input_questions', remaining),
      restore: (current) =>
        field_mutation(
          current,
          'pending_user_input_questions',
          new Map([...current.pending_user_input_questions, [request_id, questions]]),
        ),
      write: (answer_id, turn_token) =>
        child.decline_user_input(provider_id, { answer_id, turn_token }),
      write_failed: (error) => error instanceof UserInputAnswerWriteFailed,
      // A decline settles the question with the same answered event, tagged `decline` and
      // carrying no selections. The tag, not the empty list, is what marks the refusal.
      row: (fate, answer_id) =>
        new UserInputAnsweredEventPayload({
          request_id,
          answers: [],
          fate,
          answer_id,
          operation_id,
          user_input_action: UserInputAction.decline,
        }),
    };
  };
}

export async function emit_answer(
  host: SqliteProcessConversationSystem,
  turn: TurnToken,
  emit: () => Promise<unknown>,
): Promise<void> {
  const state = host.conversation_state(turn.conversation_id);
  if (state !== null)
    await state.lock.run(async () => {
      if (
        same_turn(state.running_turn?.token ?? null, turn) &&
        !state.running_turn!.callbacks_revoked
      )
        await emit();
    });
}
