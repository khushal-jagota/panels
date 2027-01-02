import { senderOnScreen } from "../senderOnScreen";

import {
  messageNotDelivered,
  promptLabelFor,
  refusalSentence,
  turnFailureSentence,
  PROMPT_DISCARDED_SENTENCE,
  TURN_STOPPED_SENTENCE
} from "./transcript";
import type { ToolCallRow, TranscriptRow } from "./transcript";
import { presentToolCall, presentTense } from "./toolCallPresentation";
import { connectionCardLine } from "./connectionCard";
import { messageContentText } from "./wire";

export { presentTense };

const LINE_MAXIMUM_CHARACTERS = 120;

type Happened = { who: string | null; text: string };

export function lastTurnFailedFrom(rows: readonly TranscriptRow[]): boolean {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at];
    if (row?.kind === "turn_ended") return row.ending === "failed";
    if (row?.kind === "prompt" || row?.kind === "agent_turn_started") return false;
  }
  return false;
}

export function whatThisRowSays(row: TranscriptRow, ownSenderLabel: string): Happened | null {
  switch (row.kind) {
    case 'credential_request':
      return { who: null, text: row.request.state === 'pending' ? `${row.request.provider} API key requested` : `${row.request.name} ${row.request.state === 'reused' ? 'saved' : row.request.state}` };
    case 'connection_card':
      return { who: null, text: connectionCardLine(row.card) };
    case "agent_turn_started":
      return { who: null, text: oneLine(row.reason) };
    case "background_task_started":
    case "background_task_ended":
      return null;
    case "prompt":
      return { who: senderOf(row.senderLabel, ownSenderLabel), text: oneLine(messageContentText(row.content)) };
    case "prompt_refused":
      return {
        who: senderOf(row.senderLabel, ownSenderLabel),
        text: oneLine(messageNotDelivered(refusalSentence(row.reason)))
      };
    case "prompt_uncertain":
      return {
        who: senderOf(row.senderLabel, ownSenderLabel),
        text: oneLine(messageContentText(row.content))
      };
    case "prompt_discarded":
      return { who: senderOf(row.senderLabel, ownSenderLabel), text: PROMPT_DISCARDED_SENTENCE };
    case "agent_message":
      return { who: null, text: oneLine(messageContentText(row.content)) };
    case "message_to_agent":
      return { who: null, text: oneLine(messageContentText(row.content)) };
    case "streaming_agent_message":
      return { who: null, text: oneLine(row.text) };
    case "tool_call":
      return { who: null, text: toolCallSentence(row) };
    case "turn_ended":
      return row.ending === "failed"
        ? { who: null, text: turnFailureSentence(row.errorSummary) }
        : null;
    case "turn_stopped":
      return { who: null, text: TURN_STOPPED_SENTENCE };
    case "permission_ask":
    case "user_input":
    case "plan_updated":
    case "model_changed":
    case "token_usage":
    case "context_compacted":
    case "safety_check_refused":
    case "command_reply":
    case "system_notice":
    case "ticket_created":
    case "manager_created":
    case "manager_setup":
    case "package_drafted":
    case "proposal_filed":
    case "proposal_decided":
      return null;
  }
}

export function senderOf(senderLabel: string, ownSenderLabel: string): string {
  return senderOnScreen(promptLabelFor(senderLabel, ownSenderLabel) ?? "owner");
}

export function toolCallSentence(row: ToolCallRow): string {
  const sentence = presentToolCall(row).sentence;
  return oneLine(sentence);
}

function oneLine(text: string): string {
  const at = text.indexOf("\n");
  const first = (at === -1 ? text : text.slice(0, at)).trim();
  return first.length <= LINE_MAXIMUM_CHARACTERS
    ? first
    : `${first.slice(0, LINE_MAXIMUM_CHARACTERS - 1).trimEnd()}…`;
}
