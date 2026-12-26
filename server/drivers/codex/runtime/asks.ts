import {
  PermissionAskOption,
  UserInputOption,
  UserInputQuestion,
} from '../../../conversation/events.ts';
import type { UserInputAnswer } from '../../../conversation/events.ts';
import * as P from './protocol.ts';
import { RUN_A_COMMAND, USE_THE_INTERNET } from '../../core/ask_words.ts';
export const PERMISSION_ASK_OPTIONS = [
  new PermissionAskOption({ option_id: 'accept', label: 'Approve', option_kind: 'allow_once' }),
  new PermissionAskOption({
    option_id: 'acceptForSession',
    label: 'Approve for the rest of this session',
    option_kind: 'allow_always',
  }),
  new PermissionAskOption({ option_id: 'decline', label: 'Decline', option_kind: 'reject_once' }),
];
/** Codex sends the shell call. A person reads the command that the agent wrote. */
export function plain_command(command: string): string {
  const quoted = /^(?:\/\S*\/)?(?:ba|z|da)?sh -l?c (.+)$/s.exec(command)?.[1];
  if (quoted === undefined) return command;
  const word = /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])|([^\s'"\\]+)/gy;
  let plain = '';
  let end = 0;
  for (const match of quoted.matchAll(word)) {
    const [text, single, double, escaped, bare] = match;
    plain += single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped ?? bare ?? '';
    end = match.index + text.length;
  }
  return end === quoted.length ? plain : command;
}
export function permission_ask(
  method: string,
  params: P.HandledServerRequest,
  /** The changes that Codex named when this step started. */
  changed_files: (item_id: string) => string | null,
): { turn_id: string; title: string; detail: string | null; reason: string | null } | null {
  if (method === 'item/commandExecution/requestApproval') {
    const given = params as P.CommandExecutionRequestApprovalParams;
    const site = given.networkApprovalContext?.host;
    return {
      turn_id: given.turnId,
      title: site ? USE_THE_INTERNET : RUN_A_COMMAND,
      detail: site || (given.command ? plain_command(given.command) : given.cwd),
      reason: given.reason,
    };
  }
  if (method === 'item/fileChange/requestApproval') {
    const given = params as P.FileChangeRequestApprovalParams;
    return {
      turn_id: given.turnId,
      title: 'Change files',
      detail:
        [
          changed_files(given.itemId),
          given.grantRoot && `From now on, every file in ${given.grantRoot}`,
        ]
          .filter(Boolean)
          .join('\n') || null,
      reason: given.reason,
    };
  }
  return null;
}
export function approval_answer(method: string, decision: string): Record<string, unknown> {
  return (
    method === 'item/fileChange/requestApproval'
      ? P.FileChangeRequestApprovalResponse
      : P.CommandExecutionRequestApprovalResponse
  ).read({ decision });
}
export function user_input_questions(
  questions: readonly P.ToolRequestUserInputQuestion[],
): readonly UserInputQuestion[] {
  if (!questions.length) throw new Error('Codex requested user input without any questions');
  const translated: UserInputQuestion[] = [];
  const ids = new Set<string>();
  for (const question of questions) {
    const id = question.id.trim();
    const header = question.header.trim();
    const prompt = question.question.trim();
    if (!id || !header || !prompt)
      throw new Error('Codex requested user input with a blank id, header, or question');
    if (ids.has(id)) throw new Error(`Codex repeated user-input question id ${JSON.stringify(id)}`);
    if (question.isSecret)
      throw new Error(`Codex question ${JSON.stringify(id)} asks for unsupported secret input`);
    const options = (question.options ?? []).map(
      (option) =>
        new UserInputOption({ label: option.label.trim(), description: option.description.trim() }),
    );
    if (options.some((option) => !option.label || !option.description))
      throw new Error(
        `Codex question ${JSON.stringify(id)} has an option without a label or description`,
      );
    ids.add(id);
    translated.push(
      new UserInputQuestion({
        question_id: id,
        header,
        question: prompt,
        options,
        multi_select: false,
        allow_other: Boolean(question.isOther) || !options.length,
      }),
    );
  }
  return translated;
}
export function user_input_answer(answers: readonly UserInputAnswer[]): Record<string, unknown> {
  return P.ToolRequestUserInputResponse.read({
    answers: Object.fromEntries(
      answers.map((answer) => [answer.question_id, { answers: [...answer.answers] }]),
    ),
  });
}
