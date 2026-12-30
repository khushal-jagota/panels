import { preselectedValue } from "../../composer";
import type {
  BackendModel,
  ConversationBackendKey,
  PromptDeliveryMode
} from "../../wire";
import type {
  ComposerRunControlsInput,
  ComposerRunControlsView,
  ComposerRunSelection,
  ComposerRunSelectionIntent
} from "../contracts";
import { accountCards, chosenAccountId } from "../../accountCards";
import { canSwitchAccount, resolveModelPicker } from "../../modelPicker";

type ActiveCatalog = Readonly<{
  models: readonly BackendModel[];
  effortOptions: readonly string[];
  startsOnModel: string | null;
  startsOnReasoningEffort: string | null;
}>;

function activeCatalog(input: ComposerRunControlsInput): ActiveCatalog {
  const switchedBackend = input.selection !== null && shownRow(input) !== savedRow(input);
  if (!switchedBackend) {
    return {
      models: input.models,
      effortOptions: input.effortOptions,
      startsOnModel: input.startsOnModel,
      startsOnReasoningEffort: input.startsOnReasoningEffort
    };
  }
  const row = shownRow(input);
  const snapshot = accountCards(input.backends).find(card => card.account_id === row);
  return {
    models: snapshot?.available_models ?? [],
    effortOptions: snapshot?.reasoning_effort_options ?? [],
    startsOnModel: snapshot?.default_model_id ?? null,
    startsOnReasoningEffort: snapshot?.default_reasoning_effort ?? null
  };
}

function savedRow(input: ComposerRunControlsInput): string | null {
  return input.backendKey === null ? null : chosenAccountId(input.backends, input.backendKey, input.accountId);
}

/** The account that the picker shows as chosen. */
function shownRow(input: ComposerRunControlsInput): string | null {
  const { selection } = input;
  if (selection === null || (input.conversationExists && selection.backendKey !== input.backendKey)) return savedRow(input);
  return selection.accountId ?? (selection.backendKey === input.backendKey ? savedRow(input)
    : chosenAccountId(input.backends, selection.backendKey, null));
}

function shownBackend(
  input: ComposerRunControlsInput
): ConversationBackendKey | null {
  return input.conversationExists
    ? input.backendKey
    : (input.selection?.backendKey ?? input.backendKey);
}

export function deliveryModesFor(
  input: Pick<ComposerRunControlsInput, "supportsSteer" | "askWaiting">
): readonly PromptDeliveryMode[] {
  if (input.askWaiting === "holds") return ["queue", "send_now"];
  return input.supportsSteer === false ? ["queue", "send_now"] : ["steer", "queue", "send_now"];
}

/**
 * With nothing running, a send carries steer, which the server treats as starting the next turn
 * in an idle conversation.
 */
export function effectiveDeliveryMode(
  input: Pick<ComposerRunControlsInput, "running" | "deliveryMode" | "supportsSteer" | "askWaiting">
): PromptDeliveryMode {
  if (!input.running) return "steer";
  const offered = deliveryModesFor(input);
  return input.deliveryMode !== undefined && offered.includes(input.deliveryMode)
    ? input.deliveryMode
    : offered[0];
}

function submitProjection(
  input: ComposerRunControlsInput,
  pickNeedsModel: boolean,
  mode: PromptDeliveryMode
): ComposerRunControlsView["submit"] {
  const sending = input.sendsInFlight > 0 && !input.running;
  const words = sending
    ? "On its way"
    : pickNeedsModel
    ? "Choose a model first"
    : input.askWaiting === "answers"
      ? "Send this answer"
      : !input.running
      ? "Send this message"
      : mode === "steer"
        ? "Steer this message"
        : mode === "send_now" ? "Send this message now" : input.askWaiting === "holds" ? "Hold this message until the turn ends" : "Queue this message";
  return {
    active: input.hasSendableContent,
    sending,
    // A backend picked without a model is not a choice: sending would run on another one.
    disabled: input.inputDisabled || !input.hasSendableContent || pickNeedsModel,
    title: words,
    ariaLabel: words
  };
}

export function resolveComposerRunControls(
  input: ComposerRunControlsInput
): ComposerRunControlsView {
  const catalog = activeCatalog(input);
  const selection = input.selection;
  const backendKey = shownBackend(input);
  const switching = input.conversationExists && shownRow(input) !== savedRow(input);
  const queueSwitch = switching && input.running;
  const mode = queueSwitch ? "queue" : effectiveDeliveryMode(input);
  const current = backendKey === input.backendKey ? input.current : { model: null, reasoningEffort: null };
  const shownModel =
    selection?.model
    ?? preselectedValue(current.model, catalog.startsOnModel);
  const shownEffort = selection?.model != null
    ? selection.reasoningEffort
    : preselectedValue(current.reasoningEffort, catalog.startsOnReasoningEffort);

  return {
    normalizedSelection: selection,
    carriedRunSelection: selection === null || backendKey === null || !shownModel
      ? null
      : { backendKey, ...(selection.accountId === undefined || selection.backendKey !== backendKey ? {} : { accountId: selection.accountId }),
        model: shownModel, reasoningEffort: shownEffort || null },
    disabled: input.inputDisabled,
    readError: input.readError,
    picker: resolveModelPicker({
      backendKey,
      accountId: shownRow(input),
      removedAccounts: input.removedAccounts,
      drivers: input.drivers,
      model: shownModel || null,
      reasoningEffort: shownEffort || null,
      backends: input.backends,
      backendLocked: input.conversationExists,
      conversationAccountId: input.accountId,
      models: catalog.models,
      backendEffortOptions: catalog.effortOptions,
      defaultModel: catalog.startsOnModel,
      defaultReasoningEffort: catalog.startsOnReasoningEffort
    }),
    pickerSource: {
      backends: input.backends,
      models: catalog.models,
      backendEffortOptions: catalog.effortOptions
    },
    submit: submitProjection(input, selection !== null && !shownModel, mode),
    showStop: input.running && input.askWaiting === null,
    deliveryMode: mode,
    showDeliveryMode: input.running && !queueSwitch && input.askWaiting !== "answers",
    deliveryModes: deliveryModesFor(input)
  };
}

/** The saved account cannot run on a cloud computer, and its menu does not show it. A choice there
 *  names the first account, or it would look like no change. */
function namesFirstAccount(input: ComposerRunControlsInput): boolean {
  return input.runsOnFirstAccount === true && input.accountId != null;
}

export function applyComposerRunSelectionIntent(
  input: ComposerRunControlsInput,
  intent: ComposerRunSelectionIntent
): ComposerRunSelection {
  switch (intent.intent) {
    case "choose_backend": {
      if (intent.row === shownRow(input)) return input.selection;
      const card = accountCards(input.backends).find(candidate => candidate.account_id === intent.row);
      if (card === undefined) return input.selection;
      const backendKey = card.backend_key;
      if (input.conversationExists && (backendKey !== input.backendKey || input.accountId == null ||
          !canSwitchAccount(backendKey, input.drivers) || !card.readiness.selectable ||
          (intent.row !== input.accountId && card.readiness.login.state !== "signed_in"))) return input.selection;
      const accountId = input.conversationExists || card.account_name !== null || namesFirstAccount(input) ? card.account_id : undefined;
      if (backendKey !== shownBackend(input)) return { backendKey, accountId, model: null, reasoningEffort: null };
      // Another account of the same program keeps the model and the reasoning.
      const { picker } = resolveComposerRunControls(input);
      return { backendKey, accountId, model: picker.modelValue || null, reasoningEffort: picker.reasoningEffort || null };
    }
    case "choose_model": {
      const backendKey = shownBackend(input);
      if (backendKey === null) return input.selection;
      return { backendKey, accountId: input.selection?.accountId ?? (namesFirstAccount(input) ? backendKey : undefined), model: intent.model, reasoningEffort: intent.reasoningEffort };
    }
  }
}

/** v8 (8): the empty composer's one placeholder. */
export const COMPOSER_PLACEHOLDER = "Write a message";
export const ASK_REPLY_PLACEHOLDER = "Or write a reply";
export const LISTED_ANSWERS_PLACEHOLDER = "Choose an answer above";

export function composerPlaceholderFor(
  askWaiting: ComposerRunControlsInput["askWaiting"],
  listedAnswersOnly = false
): string {
  // v8 (8): one placeholder everywhere, in the pane and the dock: "Write a message". Under an
  // ask, the composer line is the place for an own answer, or for a message the turn will
  // read once it goes on. (The caller's role-named base is no longer shown.)
  // v15 (7): every ask (a question or a permission) says the same thing: "Or write a reply".
  // A question with only listed choices takes no words, so its box does not ask for them.
  if (listedAnswersOnly) return LISTED_ANSWERS_PLACEHOLDER;
  if (askWaiting !== null) return ASK_REPLY_PLACEHOLDER;
  return COMPOSER_PLACEHOLDER;
}
