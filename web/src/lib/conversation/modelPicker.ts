import { accountEmail, type RemovedAgentAccount } from "../agentAccounts";
import { accountCards, accountDetail, chosenAccountId, type AccountCard } from "./accountCards";
import { readWarning } from "./backendCardLine";
import { effortOptionsFor, modelDisplayName, reasoningDescriptor } from "./composer";
import type { DriverPresentation } from "../drivers/contracts";
import { backendLabel, backendMark, driverFor, type BackendMarkPresentation } from "../drivers/presentation";
import {
  type BackendModel,
  type BackendSnapshot,
  type ConversationBackendKey
} from "./wire";

export type ModelPickerChoice = Readonly<{
  value: string;
  name: string;
}>;

export type ModelPickerBackend = Readonly<{
  /** The ID of the account, or the key of the program where an owner has no account. */
  key: string;
  program: ConversationBackendKey;
  name: string;
  /** Only while its program has several accounts. It then stands for the name of the program. */
  account: string | null;
  email?: string;
  detail?: string;
  mark: BackendMarkPresentation;
  reason?: string | null;
}>;

export function pickerRowText(row: ModelPickerBackend, ringText: string | null) {
  const description = [row.reason, ringText].filter(Boolean).join(" ") || undefined;
  const detail = !row.reason && row.detail === ringText ? undefined : row.detail;
  return { detail, description };
}

export type ModelPickerView = Readonly<{
  /** The key of the chosen row. */
  backendKey: string | null;
  program: ConversationBackendKey | null;
  backendName: string;
  account: string | null;
  backendMark: BackendMarkPresentation | null;
  offersReasoning: boolean;
  modelValue: string;
  modelName: string;
  reasoningEffort: string;
  face: string;
  modelFace: string;
  effortFace: string;
  backends: readonly ModelPickerBackend[];
  models: readonly ModelPickerChoice[];
  backendLocked: boolean;
  canSwitchAccount: boolean;
  emptyReason: string | null;
  /** A finished model read that lacks a part. */
  incompleteReason: string | null;
  efforts: readonly ModelPickerChoice[];
  /** A model without levels in this list can still have some. */
  levelsUnread: boolean;
  defaultModel: string | null;
  defaultReasoningEffort: string | null;
}>;

export type ModelPickerInput = Readonly<{
  backendKey: ConversationBackendKey | null;
  /** The account of the choice. Null: the default. Absent: the owner has no account, so each program has one row. */
  accountId?: string | null;
  removedAccounts?: readonly RemovedAgentAccount[];
  drivers: readonly DriverPresentation[] | undefined;
  model: string | null;
  reasoningEffort: string | null;
  backends: readonly BackendSnapshot[];
  backendLocked?: boolean;
  conversationAccountId?: string | null;
  models?: readonly BackendModel[];
  backendEffortOptions?: readonly string[];
  defaultModel?: string | null;
  defaultReasoningEffort?: string | null;
}>;

/**
 * Cached snapshots from before model enablement lack the flag, so only an explicit false disables
 * a model.
 */
export function modelIsEnabled(model: BackendModel): boolean {
  return model.enabled !== false;
}

function unavailableReason({ readiness }: BackendSnapshot): string | null {
  return readiness.selectable ? null : readiness.reason;
}

export function canSwitchAccount(program: string | null, drivers: ModelPickerInput["drivers"]): boolean {
  const driver = program === null ? undefined : driverFor(program, drivers);
  return (driver?.switches_chat_account ?? driver?.offers_add_account) === true;
}

function pickerBackends(input: ModelPickerInput, switchable: boolean): ModelPickerBackend[] {
  const cards = pickerCards(input);
  if (switchable) {
    for (const card of cards) {
      if (card.backend_key !== input.backendKey || card.account_id === input.conversationAccountId || !card.readiness.selectable) continue;
      if (card.readiness.login.state !== "signed_in") {
        card.readiness = { ...card.readiness, selectable: false, reason: "Sign-in not confirmed on this machine" };
      }
    }
  }
  const available = new Set(cards.map(card => card.backend_key));
  const order = new Set(input.drivers?.map(driver => driver.driver_kind));
  for (const key of available) order.add(key);
  return [...order].filter(key => available.has(key)).flatMap(key => cards.filter(card => card.backend_key === key).map(card => ({
    key: card.account_id, program: key, name: [pickerLabel(key, input), card.account_name].filter(Boolean).join(" "), account: card.account_name,
    ...(card.account_name === null ? {} : {
      detail: accountDetail(card),
      email: card.readiness.selectable ? accountEmail(card.identity?.account_label, [card.account_name]) : undefined
    }),
    mark: backendMark(key, input.drivers), reason: unavailableReason(card)
  })));
}

function pickerCards(input: Pick<ModelPickerInput, "backends" | "accountId">): AccountCard[] {
  return accountCards(input.accountId === undefined ? input.backends.map(card => ({ ...card, accounts: undefined })) : input.backends);
}

function pickerLabel(key: string, input: ModelPickerInput): string {
  if (driverFor(key, input.drivers)?.machine_named) {
    const card = input.backends.find(candidate => candidate.backend_key === key);
    const name = card?.available_models[0]?.display_name;
    if (card?.installed && name) return name;
  }
  return backendLabel(key, input.drivers);
}

export function resolveModelPicker(input: ModelPickerInput): ModelPickerView {
  const key = input.backendKey === null || input.accountId === undefined ? input.backendKey
    : chosenAccountId(input.backends, input.backendKey, input.accountId);
  const row = pickerCards(input).find(card => card.account_id === key);
  // A removed account has no card of its own. The card of its program still knows the models.
  const snapshot = row ?? input.backends.find(card => card.backend_key === input.backendKey);
  const account = row?.account_name ?? input.removedAccounts?.find(removed => removed.account_id === key)?.name ?? null;
  const catalogModels = input.models ?? snapshot?.available_models ?? [];
  const name = input.backendKey === null ? "" : pickerLabel(input.backendKey, input);
  const unavailable = snapshot && unavailableReason(snapshot);
  const models = unavailable != null ? [] : catalogModels.filter(modelIsEnabled);
  const backendEffortOptions =
    input.backendEffortOptions ?? snapshot?.reasoning_effort_options ?? [];
  // An empty catalogue (unread, uninstalled or awaiting a fresh read), or one that lacks levels, says nothing against
  // reasoning, so the stored effort stays.
  const levelsUnread = snapshot?.model_read !== undefined;
  const catalogSaysNothing = levelsUnread || (catalogModels.length === 0 && backendEffortOptions.length === 0);
  const offersReasoning = catalogSaysNothing
    || backendEffortOptions.length > 0
    || catalogModels.some((model) => (reasoningDescriptor(model)?.options.length ?? 0) > 0);
  const defaultModel = input.defaultModel ?? snapshot?.default_model_id ?? null;
  const requested = input.model || defaultModel || "";
  const modelValue = catalogModels.find(row => row.model_id === requested)?.model_id
    ?? catalogModels.find(row => row.resolved_model_id === requested)?.model_id ?? requested;
  const modelName = modelDisplayName(catalogModels, modelValue === "" ? null : modelValue) ?? "";
  const missingAgent = input.backendKey !== null && driverFor(input.backendKey, input.drivers)?.machine_named
    && modelValue !== "" && !catalogModels.some(model => model.model_id === modelValue);
  const modelFace = missingAgent ? "Backend unavailable" : modelName;
  const efforts = offersReasoning ? effortOptionsFor(
    catalogModels,
    modelValue === "" ? null : modelValue,
    backendEffortOptions
  ) : [];
  const defaultReasoningEffort =
    input.defaultReasoningEffort ?? snapshot?.default_reasoning_effort ?? null;
  const reasoningEffort = unavailable || offersReasoning ? input.reasoningEffort ?? "" : "";

  const switchable = !!input.backendLocked && input.conversationAccountId != null && canSwitchAccount(input.backendKey, input.drivers);
  const backends = pickerBackends(input, switchable);
  const choice = (candidate: BackendModel): ModelPickerChoice => ({
    value: candidate.model_id,
    name: modelDisplayName(catalogModels, candidate.model_id)!
  });
  return {
    backendKey: key,
    program: input.backendKey,
    backendName: name,
    account,
    backendMark: input.backendKey === null ? null : backendMark(input.backendKey, input.drivers),
    offersReasoning,
    modelValue,
    modelName,
    reasoningEffort,
    face: [modelFace, reasoningEffort].filter(Boolean).join(" "),
    modelFace,
    effortFace: reasoningEffort,
    backends,
    models: (unavailable ? catalogModels : models).map(choice),
    backendLocked: input.backendLocked ?? false,
    canSwitchAccount: switchable,
    emptyReason: models.length ? null : input.backendKey === null
      ? (backends.length ? "Choose a backend." : "No backends available on this machine.")
      : unavailable ?? `${name} model list is unavailable.`,
    incompleteReason: readWarning(snapshot?.readiness.models) ?? (models.length > 0 ? incompleteModelsReason(snapshot, name) : null),
    efforts,
    levelsUnread,
    defaultModel,
    defaultReasoningEffort,

  };
}

/** A finished model read that lacks a part. A read that still runs, and an older machine, say nothing. */
export function incompleteModelsReason(card: Pick<BackendSnapshot, "model_read"> | null | undefined, name: string): string | null {
  return card?.model_read === "levels_missing" || card?.model_read === "model_refused" ? `${name} could not read every model.` : null;
}

export function openComposerModelPicker(from: Element | null): void {
  const trigger = from?.closest("[data-conversation-pane]")?.querySelector<HTMLButtonElement>("[data-conversation-model-picker] button[data-conversation-picker-trigger]");
  if (!trigger) return;
  trigger.focus();
  trigger.click();
}
