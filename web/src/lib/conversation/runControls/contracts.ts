import type { RunSelection, RunValues } from "../composer";
import type {
  BackendModel,
  BackendSnapshot,
  ConversationBackendKey,
} from "../wire";
import type { RemovedAgentAccount } from "../../agentAccounts";
import type { ModelPickerView } from "../modelPicker";
import type { DriverPresentation } from "../../drivers/contracts";

export type ComposerRunSelection = Readonly<{
  backendKey: ConversationBackendKey;
  /** Absent: the person named no account. */
  accountId?: string;
  model: string | null;
  reasoningEffort: string | null;
}> | null;

export type ComposerRunControlsInput = Readonly<{
  selection: ComposerRunSelection;
  readError?: string | null;
  backendKey: ConversationBackendKey | null;
  accountId?: string | null;
  runsOnFirstAccount?: boolean;
  removedAccounts?: readonly RemovedAgentAccount[];
  conversationExists: boolean;
  running: boolean;
  current: RunValues;
  models: readonly BackendModel[];
  backends: readonly BackendSnapshot[];
  drivers: readonly DriverPresentation[] | undefined;
  effortOptions: readonly string[];
  startsOnModel: string | null;
  startsOnReasoningEffort: string | null;
  inputDisabled: boolean;
  hasSendableContent: boolean;
  sendsInFlight: number;
  deliveryMode?: import("../wire").PromptDeliveryMode;
  supportsSteer?: boolean;
  askWaiting?: "answers" | "holds" | null;
}>;

export type ComposerRunSelectionIntent =
  | { intent: "choose_backend"; row: string }
  | { intent: "choose_model"; model: string; reasoningEffort: string | null };

export type ComposerRunControlsView = Readonly<{
  normalizedSelection: ComposerRunSelection;
  carriedRunSelection: RunSelection | null;
  disabled: boolean;
  picker: ModelPickerView;
  readError?: string | null;
  pickerSource: Readonly<{
    backends: readonly BackendSnapshot[];
    models: readonly BackendModel[];
    backendEffortOptions: readonly string[];
  }>;
  submit: Readonly<{
    active: boolean;
    sending: boolean;
    disabled: boolean;
    title: string;
    ariaLabel: string;
  }>;
  showStop: boolean;
  deliveryMode: import("../wire").PromptDeliveryMode;
  showDeliveryMode: boolean;
  deliveryModes: readonly import("../wire").PromptDeliveryMode[];
}>;

export type ComposerRunControlIntents = Readonly<{
  chooseBackend: (row: string) => void;
  chooseModel: (model: string, reasoningEffort: string | null) => void;
  chooseDeliveryMode: (mode: import("../wire").PromptDeliveryMode) => void;
  send: () => void;
  stop: () => void;
}>;
