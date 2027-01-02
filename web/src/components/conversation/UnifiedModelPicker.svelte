<script lang="ts">
  import { tick } from "svelte";
  import {
    pickerRowText,
    resolveModelPicker,
    type ModelPickerChoice,
    type ModelPickerView
  } from "../../lib/conversation/modelPicker";
  import { effortOptionsFor } from "../../lib/conversation/composer";
  import { readBackends, type BackendModel, type BackendSnapshot } from "../../lib/conversation/wire";
  import { accountCards, leftText } from "../../lib/conversation/accountCards";
  import { failureNote, refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import RefreshIcon from "../RefreshIcon.svelte";
  import BackendMark from "./BackendMark.svelte";
  import { arrive } from "../../lib/motion/presence";
  import ListboxPicker, {
    type ListboxPickerController,
    type ListboxPickerItem
  } from "./ListboxPicker.svelte";
  import PickerRail from "./PickerRail.svelte";
  import PickerRailRow from "./PickerRailRow.svelte";
  import UsageRings from "./UsageRings.svelte";

  let {
    readError = null,
    onRetry,
    view: current,
    triggerView = current,
    snapshots = $bindable(),
    models: currentModels,
    backendEffortOptions: currentEfforts,
    disabled = false,
    preferUsedProviders = false,
    showUsage = false,
    tonedMark = false,
    below = false,
    align = "left",
    chevron = "typed",
    label = "Model",
    attributes = {},
    onOpen,
    onClose,
    afterChoose,
    onChooseBackend,
    onSaveAccount,
    onChooseModel
  }: {
    readError?: string | null;
    onRetry?: () => Promise<void>;
    view: ModelPickerView;
    /** What the closed control shows, when it is not what the open panel lists. */
    triggerView?: ModelPickerView;
    snapshots: readonly BackendSnapshot[];
    models: readonly BackendModel[];
    backendEffortOptions: readonly string[];
    disabled?: boolean;
    chevron?: "typed" | "drawn" | "none";
    preferUsedProviders?: boolean;
    showUsage?: boolean;
    tonedMark?: boolean;
    below?: boolean;
    align?: "left" | "right";
    label?: string;
    attributes?: Record<string, string | undefined>;
    onOpen?: () => void;
    onClose?: () => void;
    afterChoose?: () => void;
    onChooseBackend: (row: string) => void;
    /** A program without in-chat switching saves the account for the next conversation. */
    onSaveAccount?: (accountId: string, model: string, effort: string | null) => void;
    onChooseModel: (model: string, reasoningEffort: string | null) => void;
  } = $props();

  let showing = $state<"models" | "efforts">("models");
  let pendingModel = $state<string | null>(null);
  let feedback = $state<string | null>(null);
  let refreshing = $state(false);
  let picker = $state<ListboxPickerController>(null!);

  let cards = $derived(accountCards(snapshots));
  // A choice for the next conversation must never change the open chat's composer.
  let nextAccount = $state<string | null>(null);
  const preview = $derived(nextAccount === null ? null : cards.find(card => card.account_id === nextAccount));
  const models = $derived(preview ? preview.available_models : currentModels);
  const backendEffortOptions = $derived(preview ? preview.reasoning_effort_options : currentEfforts);
  const view = $derived(preview ? {
    ...resolveModelPicker({ backendKey: preview.backend_key, accountId: preview.account_id, drivers: undefined,
      backends: snapshots, model: null, reasoningEffort: null }),
    backends: current.backends
  } : current);
  let severalAccounts = $derived(view.backends.some(row => row.account !== null));
  let displayed = $derived({
    backendKey: view.backendKey,
    model: view.modelValue,
    reasoningEffort: view.reasoningEffort || null
  });
  let currentEffort = $derived(displayed.reasoningEffort);
  let activeBackendKey = $derived(displayed.backendKey);
  let effortRows = $derived(!view.emptyReason && view.offersReasoning && view.models.length
    ? effortOptionsFor(models, pendingModel ?? displayed.model ?? "", backendEffortOptions)
    : []);
  let rows = $derived((showing === "models" ? view.models : effortRows) as readonly ListboxPickerItem[]);
  let chosenValue = $derived(showing === "models" ? displayed.model : currentEffort ?? "");
  let triggerFace = $derived(triggerView.face);
  let showAllProviders = $state(false);
  let visibleProviders = $derived.by(() => {
    if (!preferUsedProviders || showAllProviders) return view.backends;
    const used = new Set(snapshots.filter(card => card.used_in_conversation).map(card => card.backend_key));
    if (!used.size) return view.backends;
    return view.backends.filter(row => row.key === activeBackendKey || used.has(row.program));
  });
  let usageChecking = $derived(showUsage && cards.some((snapshot) => snapshot.cached_usage?.checking === true));
  let usageBusy = $derived(refreshing || usageChecking);
  let usageFailures = $derived(showUsage
    ? visibleProviders.flatMap((backend) => {
        const usage = snapshotFor(backend.key)?.cached_usage;
        const note = usage && !usage.checking ? failureNote(usage, Date.now()) : null;
        return note && showsBackendUsage(backend.key) ? [`${backend.name}: ${note.replace(/\.$/, "")}`] : [];
      }).join(". ") || null
    : null);
  let foot = $derived(feedback ?? readError ?? (showing === "models" ? view.emptyReason : null) ?? usageFailures ?? (nextAccount ? "Choose a model for the next conversation." : view.incompleteReason));
  let pickerBusy = $derived(disabled);

  function snapshotFor(key: string): BackendSnapshot | null {
    return cards.find((card) => card.account_id === key) ?? null;
  }

  function showsBackendUsage(key: string): boolean {
    const snapshot = snapshotFor(key);
    return snapshot?.readiness.login.state !== "signed_out";
  }

  function preparePanel(): void {
    showAllProviders = false;
    onOpen?.();
    showing = "models";
    pendingModel = null;
    feedback = null;
  }

  function take(choice: ModelPickerChoice): void {
    if (disabled || view.emptyReason) return;
    if (showing === "models") {
      const efforts = view.offersReasoning ? effortOptionsFor(models, choice.value, backendEffortOptions) : [];
      if (!efforts.length) {
        // Without its levels, the saved model still keeps its saved effort.
        finish(choice.value, view.levelsUnread && choice.value === displayed.model ? currentEffort : null);
        return;
      }
      pendingModel = choice.value;
      showing = "efforts";
      void tick().then(() => picker.setActiveValue(currentEffort ?? ""));
      return;
    }
    finish(pendingModel ?? displayed.model ?? "", choice.value);
  }

  function finish(model: string, effort: string | null): void {
    if (nextAccount !== null) onSaveAccount?.(nextAccount, model, effort);
    else onChooseModel(model, effort);
    pendingModel = null;
    picker.close(!afterChoose);
    if (afterChoose) void tick().then(afterChoose);
  }

  function chooseBackend(key: string): void {
    if (disabled) return;
    feedback = null;
    showing = "models";
    pendingModel = null;
    if (key === activeBackendKey) return;
    const next = current.backends.find(row => row.key === key);
    if (current.backendLocked && !current.canSwitchAccount && next?.program === current.program && key !== current.backendKey) {
      if (!onSaveAccount) {
        feedback = "Start a new conversation to use " + next.name + ".";
        return;
      }
      nextAccount = key;
    } else {
      nextAccount = null;
      if (key !== current.backendKey) onChooseBackend(key);
    }
    void tick().then(() => picker.setActiveValue(displayed.model));
  }

  function showReasoning(): void {
    if (disabled) return;
    feedback = null;
    pendingModel = null;
    showing = "efforts";
    void tick().then(() => picker.setActiveValue(currentEffort ?? ""));
  }

  async function runRefresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    feedback = null;
    try {
      await refreshUsageAccounts();
      if (onRetry) await onRetry();
      else snapshots = await readBackends();
    } catch (error) {
      feedback = error instanceof Error ? error.message : "The read failed. Check again.";
    } finally { refreshing = false; }
    await tick();
    picker.focusList();
  }
</script>

<ListboxPicker
  items={rows}
  selectedValue={chosenValue}
  {disabled}
  selectionDisabled={pickerBusy || !!view.emptyReason}
  label={`${label}: ${triggerView.backendName} ${triggerFace} ${triggerView.account ?? ""}`.trim()}
  listLabel={showing === "models" ? "Models" : "Reasoning efforts"}
  kind="rail"
  {chevron}
  {below}
  {align}
  attributes={{ "data-conversation-model-picker": "", ...attributes }}
  panelBusy={pickerBusy}
  bind:controller={picker}
  triggerAttributes={{ "data-conversation-picker-trigger": "" }}
  panelAttributes={{ "data-conversation-picker-panel": "" }}
  optionAttributes={(choice, active, selected) => ({
    "data-conversation-picker-choice": choice.value,
    "data-conversation-picker-active": active ? "true" : undefined,
    "data-conversation-picker-chosen": selected ? "true" : undefined
  })}
  onOpen={preparePanel}
  onClose={() => { nextAccount = null; onClose?.(); }}
  onChoose={(value) => {
    const choice = rows.find((row) => row.value === value);
    if (choice) take(choice as ModelPickerChoice);
  }}
>
  {#snippet triggerContent(open)}
    {#if triggerView.backendMark || triggerFace}<span class="model-picker-trigger-face" in:arrive={{ from: { opacity: 0 }, timing: "state" }}>
    {#if triggerView.backendMark}<BackendMark mark={triggerView.backendMark} toned={tonedMark} />{/if}
    {#if triggerFace}<span class="model-picker-face">{triggerView.modelFace}{#if triggerView.effortFace}{" "}<span class="model-picker-effort">{triggerView.effortFace}</span>{/if}{#if triggerView.account}{" "}<span class="model-picker-account">{triggerView.account}</span>{/if}</span>{/if}
    </span>{/if}
  {/snippet}
  {#snippet beforeList()}
    <PickerRail label="Backend and reasoning" attributes={{ "data-conversation-backend-rail": "" }}>
      {#each visibleProviders as backend (backend.key)}
        {@const usage = showUsage && showsBackendUsage(backend.key) ? snapshotFor(backend.key)?.cached_usage : null}
        {@const row = pickerRowText(backend, severalAccounts && usage ? leftText({ cached_usage: usage }) : null)}
        <PickerRailRow
          held={backend.key === activeBackendKey}
          on={backend.key === activeBackendKey && showing === "models"}
          disabled={pickerBusy || !!backend.reason}
          label={backend.name}
          email={backend.email}
          detail={row.detail}
          attributes={{
            title: row.description,
            "aria-description": row.description,
            "data-conversation-backend": backend.key,
            "data-conversation-backend-showing": backend.key === activeBackendKey ? "true" : undefined,
            "aria-pressed": backend.key === activeBackendKey && showing === "models" ? "true" : "false"
          }}
          onclick={() => chooseBackend(backend.key)}
        >
          {#snippet icon()}<BackendMark mark={backend.mark} />{/snippet}
          {#snippet trailing()}
            {#if usage}
              <UsageRings windows={usage.windows} checking={usage.checking} compact lowest={severalAccounts} />
            {/if}
          {/snippet}
        </PickerRailRow>
      {/each}
      {#if visibleProviders.length < view.backends.length}
        <PickerRailRow label="Show all providers" onclick={() => showAllProviders = true} />
      {/if}
      <div class="model-picker-tools">
        <PickerRailRow
          disabled={pickerBusy || usageBusy}
          label="Refresh"
          attributes={{
            "data-conversation-picker-refresh": "",
            "aria-busy": usageBusy ? "true" : "false"
          }}
          onclick={() => void runRefresh()}
        >
          {#snippet icon()}<RefreshIcon spinning={usageBusy} size={13} />{/snippet}
        </PickerRailRow>
        {#if effortRows.length}
        <PickerRailRow
          on={showing === "efforts"}
          disabled={pickerBusy}
          label="Reasoning"
          attributes={{
            "data-conversation-picker-reasoning": "",
            "aria-pressed": showing === "efforts" ? "true" : "false",
          }}
          onclick={showReasoning}
        >
          {#snippet icon()}
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.5 14h3.4v6.5H3.5Zm6.8-4h3.4v10.5h-3.4Zm6.8-6.5h3.4v17h-3.4Z" /></svg>
          {/snippet}
        </PickerRailRow>
        {/if}
      </div>
    </PickerRail>
  {/snippet}
  {#snippet optionContent(choice)}
    <span class="model-picker-choice-name">{choice.name}</span>
  {/snippet}
  {#snippet afterList()}
    {#if foot}
      <div class="model-picker-foot" data-conversation-picker-feedback aria-live="polite">{foot}</div>
    {/if}
  {/snippet}
</ListboxPicker>

<style>
  :global(.picker-rail-row[data-conversation-backend]) { flex-shrink: 0; color: var(--text-strong); }
  :global(.picker-rail-row[data-conversation-backend] .picker-rail-row-detail:not(.account-email)) { white-space: normal; overflow-wrap: anywhere; }
  .model-picker-trigger-face { display: inline-flex; align-items: center; gap: inherit; min-width: 0; }
  .model-picker-face { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-default); }
  .model-picker-effort { color: var(--text-faint); }
  .model-picker-account { display: inline-block; max-width: 12ch; margin-left: .45em; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; font-weight: 400; color: var(--tone-tertiary); }
  @media (max-width:720px) {
    .model-picker-face:has(.model-picker-account) .model-picker-effort { display: none; }
    .model-picker-account { max-width: 7ch; }
  }
  .model-picker-tools { padding-top: var(--space-1); border-top: var(--border-hairline) solid var(--border-color); }
  .model-picker-tools svg { width: 13px; height: 13px; }
  .model-picker-choice-name { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .model-picker-foot {
    contain: inline-size; overflow-wrap: anywhere;
    grid-column: 1 / -1; border-top: var(--border-hairline) solid var(--border-color);
    background: var(--surface-recessed); color: var(--text-muted); font-size: var(--type-xs);
    line-height: 1.45; padding: var(--space-2) var(--space-3);
  }
</style>
