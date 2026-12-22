import type {
  ConversationEvent,
  OwnerSendBody,
  PermissionAskOption,
  PromptDeliveryFate,
  PromptDeliveryMode,
  SentMessagePiece
} from "./wire";
import type { ConversationBackendKey } from "./wire";
import type { ProviderOptionDescriptor, SelectProviderOptionDescriptor } from "../usage/contracts/model";
import type { TranscriptRow } from "./transcript";
import { messageNotDelivered, refusalSentence } from "./transcript";
import { latestMessageOutcomes } from "./messageOutcome";

/** Reserve key 1 for one-time approval. A broader grant never inherits that shortcut. */
export function permissionAnswerRows(ask: { options: readonly PermissionAskOption[] }) {
  const options = ask.options;
  const once = options.filter(option => option.option_kind === "allow_once");
  const other = options.filter(option => option.option_kind !== "allow_once" && !isReject(option));
  const ordered = [...once, ...other, ...options.filter(isReject)];
  return ordered.map((option, index) => {
    const digit = index + (once.length ? 1 : 2);
    return {
      optionId: option.option_id,
      label: option.label,
      emphasis: option.option_kind === "allow_once" ? "primary" : isReject(option) ? "decline" : "option",
      shortcutDigit: digit <= 9 ? digit : null
    };
  });
}

function isReject(option: PermissionAskOption): boolean {
  return option.option_kind.startsWith("reject");
}

export type RunValues = {
  backendKey: ConversationBackendKey | null;
  model: string | null;
  reasoningEffort: string | null;
};

export type RunSelection = Readonly<{
  backendKey: ConversationBackendKey;
  model: string;
  reasoningEffort: string | null;
}>;

export function runSelectionToSend(
  runsNow: RunValues,
  selection: RunSelection | null
): RunSelection | null {
  if (selection === null) return null;
  const unchanged = selection.backendKey === runsNow.backendKey
    && selection.model === runsNow.model
    && selection.reasoningEffort === runsNow.reasoningEffort;
  return unchanged ? null : selection;
}

export function sendBodyFor(input: {
  message: { content: SentMessagePiece[]; senderLabel: string; mode: PromptDeliveryMode; messageId: string;
    sentAtUnixMilliseconds: number; reconcilesSequence?: number };
  runsNow: RunValues;
  selection: RunSelection | null;
  conversationId: string | null;
}): OwnerSendBody {
  const selection = runSelectionToSend(input.runsNow, input.selection);
  return {
    conversation_id: input.conversationId,
    content: input.message.content,
    sender_label: input.message.senderLabel,
    mode: input.message.mode,
    sender_message_id: input.message.messageId,
    sent_at_unix_milliseconds: input.message.sentAtUnixMilliseconds,
    ...(input.message.reconcilesSequence === undefined ? {} : { reconciles_sequence: input.message.reconcilesSequence }),
    ...(selection === null ? {} : {
      backend_key: selection.backendKey,
      model: selection.model,
      reasoning_effort: selection.reasoningEffort
    })
  };
}

import { model_name } from "../../../../server/conversation/logic/model_name";

export function modelDisplayName(
  models: readonly { model_id: string; display_name: string | null; resolved_display_name?: string | null; resolved_model_id?: string | null }[],
  value: string | null
): string | null {
  if (value === null) return null;
  const match = models.find(row => row.model_id === value) ?? models.find(row => row.resolved_model_id === value);
  return model_name(value, match?.resolved_display_name ?? match?.display_name);
}

export function modelDetail(
  models: readonly { model_id: string; detail?: string | null }[],
  value: string | null
): string | null {
  if (value === null) return null;
  return models.find((model) => model.model_id === value)?.detail ?? null;
}

export function preselectedValue(
  currentValue: string | null,
  whatItWouldStartOn: string | null | undefined
): string | null {
  return currentValue ?? whatItWouldStartOn ?? null;
}

export function reasoningDescriptor(
  model: { option_descriptors?: readonly ProviderOptionDescriptor[] }
): SelectProviderOptionDescriptor | null {
  return model.option_descriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.type === "select" && descriptor.role === "reasoning"
  ) ?? null;
}

export function effortOptionsFor(
  models: readonly { model_id: string; option_descriptors?: readonly ProviderOptionDescriptor[] }[],
  modelInForce: string | null,
  backendOptions: readonly string[]
): readonly { value: string; name: string }[] {
  if (modelInForce === null) return backendOptions.map((effort) => ({ value: effort, name: effort }));
  const model = models.find((candidate) => candidate.model_id === modelInForce);
  const descriptor = model === undefined ? null : reasoningDescriptor(model);
  return descriptor?.options.map((option) => ({ value: option.id, name: option.label })) ?? [];
}

/** A shapeless ask must still be escapable, or the person is left with no way out of a wait. */
export type AskShape = "permission" | "question" | "shapeless";

export function askShape(ask: { options?: readonly PermissionAskOption[] } | null): AskShape {
  const options = ask?.options ?? [];
  if (options.length === 0) return "shapeless";
  const offersPermission = options.some(
    (option) => option.option_kind.startsWith("allow") || option.option_kind.startsWith("reject")
  );
  return offersPermission ? "permission" : "question";
}

export type AskQuestionChoice = {
  optionId: string;
  label: string;
  shortcutDigit: number | null;
};

export function askQuestionChoices(
  ask: { options?: readonly PermissionAskOption[] } | null
): AskQuestionChoice[] {
  return (ask?.options ?? []).map((option, index) => ({
    optionId: option.option_id,
    label: option.label,
    shortcutDigit: index < 9 ? index + 1 : null
  }));
}

export function askChoiceForDigit(
  ask: { options?: readonly PermissionAskOption[] } | null,
  digit: number
): AskQuestionChoice | null {
  if (!Number.isInteger(digit) || digit < 1 || digit > 9) return null;
  return askQuestionChoices(ask)[digit - 1] ?? null;
}

export type ConversationSendOutcome = "accepted" | "refused" | "uncertain";

export function conversationSendOutcomeOfFate(fate: PromptDeliveryFate): ConversationSendOutcome {
  switch (fate.fate) {
    case "accepted":
    case "started":
    case "queued":
    case "injected":
      return "accepted";
    case "refused":
    case "suppressed":
      return "refused";
    case "uncertain":
      return "uncertain";
  }
}

export function fateSentence(fate: PromptDeliveryFate): string | null {
  switch (fate.fate) {
    case "accepted":
    case "started":
      return null;
    case "queued":
      return null;
    case "injected":
      return null;
    case "refused":
      return messageNotDelivered(refusalSentence(fate.refusal_reason, fate.reason));
    case "uncertain":
      return "delivery uncertain · do not resend";
    case "suppressed":
      return `not sent · ${fate.reason}`;
  }
}

export function recordedMessageFateSentence(
  events: readonly ConversationEvent[], messageId: string | null, fallback: string | null
): string | null {
  const outcome = messageId === null ? undefined : latestMessageOutcomes(events).get(messageId);
  switch (outcome?.kind) {
    case "prompt":
    case "prompt_discarded": return null;
    case "prompt_delivery_refused":
      return messageNotDelivered(refusalSentence(outcome.payload.refusal_reason));
    case "prompt_delivery_uncertain": return "delivery uncertain · do not resend";
    default: return fallback;
  }
}

