import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AgentMessageCompleted,
  AgentMessageDelta,
  PermissionAskRaised,
  TokenUsageReported,
  TurnEnded,
  UserInputRequested,
} from '../conversation/backends/contracts.ts';
import type { BackendEventValue } from '../conversation/backends/contracts.ts';
import {
  ConversationAccess,
  ConversationRoleMaterials,
  PromptDeliveryMode,
  ResolvedConversationStart,
  WorkspacePathPolicy,
} from '../conversation/contracts.ts';
import { ConversationTurnEnding } from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import {
  AgentAnswerRefused,
  refusal_from_words,
  type AgentAnswer,
  type AgentQuestion,
} from '../drivers/core/question.ts';
import type { MachineAdapterHost } from '../executor/machine/adapters.ts';
import { RECORD_ROOT_ENV } from '../worker_supervision/config.ts';

/** Answers one question with the agent that the person chose. */
export async function ask_agent(
  host: MachineAdapterHost,
  backend_key: string,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const driver = host.drivers.find((candidate) => candidate.instance_id === backend_key);
  if (driver === undefined) throw new AgentAnswerRefused('failed', `${backend_key} is not known`);
  return (
    driver.executor.answer_question?.(driver.host, question) ??
    ask_in_conversation(host, backend_key, question)
  );
}

/**
 * For an agent with no command for one question. It gets a conversation of its own that Panels
 * does not record, in an empty folder. A tool that it asks for ends the question. As in every
 * conversation of Panels, an agent that does not ask can use its tools.
 */
async function ask_in_conversation(
  host: MachineAdapterHost,
  backend_key: string,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const start = new ResolvedConversationStart({
    conversation_id: `memory-${randomUUID()}`,
    backend_key: host.drivers.find(({ instance_id }) => instance_id === backend_key)!.instance_id,
    model: question.model,
    reasoning_effort: null,
    role_materials: new ConversationRoleMaterials({
      role_text: '',
      identity_environment_variables: [
        [RECORD_ROOT_ENV, join(dirname(question.folder), 'agent-processes')],
      ],
    }),
    workspace_folder: question.folder,
    workspace_path_policy: WorkspacePathPolicy.absolute,
    access: ConversationAccess.full,
  });
  const messages: string[] = [];
  let live = '';
  let tokens = { input_tokens: 0, output_tokens: 0 };
  const { promise: ended, resolve: end, reject: fail } = Promise.withResolvers<TurnEnded>();
  void ended.catch(() => {});
  const report = async (_turn: unknown, event: BackendEventValue): Promise<void> => {
    if (event instanceof AgentMessageDelta) live += event.text_delta;
    else if (event instanceof AgentMessageCompleted)
      messages.push(event.content.map((piece) => ('text' in piece ? piece.text : '')).join(''));
    else if (event instanceof TokenUsageReported)
      tokens = {
        input_tokens: event.input_tokens ?? event.context_input_tokens ?? tokens.input_tokens,
        output_tokens: event.output_tokens ?? tokens.output_tokens,
      };
    else if (event instanceof TurnEnded) end(event);
    else if (event instanceof PermissionAskRaised || event instanceof UserInputRequested)
      fail(new AgentAnswerRefused('failed', 'The agent asked for a tool or for a person'));
  };
  const no_file = (): never => {
    throw new Error('A question of the memory has no file');
  };
  const child = host.factory(start)({
    resolved_start: start,
    event_sink: { report },
    message_files: { keep: no_file, read: no_file, media_type_of: no_file, path_of: no_file },
  });
  const stopped = () => fail(question.signal.reason);
  question.signal.addEventListener('abort', stopped, { once: true });
  try {
    await child.start(start, { vendor_session_cursor: null });
    const content = text_message_content(question.text);
    await child.write_prompt({ conversation_id: start.conversation_id, turn_number: 1 }, content, {
      sender_label: '',
      sender_content: content,
      mode: PromptDeliveryMode.send_now,
      selection_change: null,
    });
    const turn = await ended;
    const text = messages.at(-1) ?? live;
    if (turn.ending !== ConversationTurnEnding.completed || text === '') {
      const words = turn.error_summary ?? turn.standard_error_tail ?? 'The agent gave no answer';
      throw new AgentAnswerRefused(refusal_from_words(words), words);
    }
    return { text, ...tokens };
  } finally {
    question.signal.removeEventListener('abort', stopped);
    await child.stop();
  }
}

export function empty_folder(root: string): string {
  const path = join(root, 'empty');
  mkdirSync(path, { recursive: true });
  return path;
}
