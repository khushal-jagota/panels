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
import { resolveModelPicker } from "../../modelPicker";

type ActiveCatalog = Readonly<{
  models: readonly BackendModel[];
  effortOptions: readonly string[];
  startsOnModel: string | null;
  startsOnReasoningEffort: string | null;
}>;

function activeCatalog(input: ComposerRunControlsInput): ActiveCatalog {
  const switchedBackend = !input.conversationExists
    && input.selection !== null && input.selection.backendKey !== input.backendKey;
  if (!switchedBackend) {
    return {
      models: input.models,
      effortOptions: input.effortOptions,
      startsOnModel: input.startsOnModel,
      startsOnReasoningEffort: input.startsOnReasoningEffort
    };
  }
  const snapshot = input.backends.find(
    (candidate) => candidate.backend_key === input.selection?.backendKey
  );
  return {
    models: snapshot?.available_models ?? [],
    effortOptions: snapshot?.reasoning_effort_options ?? [],
    startsOnModel: snapshot?.default_model_id ?? null,
    startsOnReasoningEffort: snapshot?.default_reasoning_effort ?? null
  };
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
  pickNeedsModel: boolean
): ComposerRunControlsView["submit"] {
  const sending = input.sendsInFlight > 0 && !input.running;
  const mode = effectiveDeliveryMode(input);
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
      : { backendKey, model: shownModel, reasoningEffort: shownEffort || null },
    disabled: input.inputDisabled,
    readError: input.readError,
    picker: resolveModelPicker({
      backendKey,
      drivers: input.drivers,
      model: shownModel || null,
      reasoningEffort: shownEffort || null,
      backends: input.backends,
      backendLocked: input.conversationExists,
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
    submit: submitProjection(input, selection !== null && !shownModel),
    showStop: input.running && input.askWaiting === null,
    deliveryMode: effectiveDeliveryMode(input),
    showDeliveryMode: input.running && input.askWaiting !== "answers",
    deliveryModes: deliveryModesFor(input)
  };
}

export function applyComposerRunSelectionIntent(
  input: ComposerRunControlsInput,
  intent: ComposerRunSelectionIntent
): ComposerRunSelection {
  switch (intent.intent) {
    case "choose_backend":
      if (
        input.conversationExists
        || intent.backendKey === shownBackend(input)
      ) {
        return input.selection;
      }
      return { backendKey: intent.backendKey, model: null, reasoningEffort: null };
    case "choose_model": {
      const backendKey = shownBackend(input);
      if (backendKey === null) return input.selection;
      return { backendKey, model: intent.model, reasoningEffort: intent.reasoningEffort };
    }
  }
}

/** v8 (8): the empty composer's one placeholder. */
export const COMPOSER_PLACEHOLDER = "Write a message";
export const ASK_REPLY_PLACEHOLDER = "Or write a reply";

export function composerPlaceholderFor(input: {
  askWaiting: ComposerRunControlsInput["askWaiting"];
  mode: PromptDeliveryMode;
  running: boolean;
  base: string;
}): string {
  // v8 (8): one placeholder everywhere, in the pane and the dock: "Write a message". Under an
  // ask, the composer line is the place for an own answer, or for a message the turn will
  // read once it goes on. (The caller's role-named base is no longer shown.)
  // v15 (7): every ask (a question or a permission) says the same thing: "Or write a reply".
  if (input.askWaiting !== null) return ASK_REPLY_PLACEHOLDER;
  return COMPOSER_PLACEHOLDER;
}
