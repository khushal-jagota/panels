<script lang="ts">
  import UnifiedModelPicker from "../UnifiedModelPicker.svelte";
  import DeliveryModePicker from "./DeliveryModePicker.svelte";
  import ComposerSend from "./ComposerSend.svelte";
  import type {
    ComposerRunControlIntents,
    ComposerRunControlsView
  } from "../../../lib/conversation/runControls/contracts";

  let {
    view,
    intents,
    snapshots = $bindable(),
    beforeSubmit,
    asking = false,
    askCommitReady = false,
    onRetry,
    onSaveAccount
  }: {
    asking?: boolean;
    askCommitReady?: boolean;
    onRetry?: () => Promise<void>;
    onSaveAccount?: (accountId: string, model: string, effort: string | null) => void;
    view: ComposerRunControlsView;
    intents: ComposerRunControlIntents;
    snapshots: readonly import("../../../lib/conversation/wire").BackendSnapshot[];
    beforeSubmit?: import("svelte").Snippet;
  } = $props();
</script>

<UnifiedModelPicker
  readError={view.readError}
  {onRetry}
  {onSaveAccount}
  chevron="none"
  align="right"
  view={view.picker}
  bind:snapshots
  models={view.pickerSource.models}
  backendEffortOptions={view.pickerSource.backendEffortOptions}
  preferUsedProviders
  showUsage
  tonedMark
  disabled={view.disabled}
  attributes={{ "data-conversation-picker-model": "" }}
  afterChoose={() => {}}
  onChooseBackend={intents.chooseBackend}
  onChooseModel={intents.chooseModel}
/>

<div class="chat-submit">
  {#if view.showDeliveryMode && !asking}
    <DeliveryModePicker
      value={view.deliveryMode}
      modes={view.deliveryModes}
      disabled={view.disabled}
      onChoose={intents.chooseDeliveryMode}
    />
  {/if}
  {#if beforeSubmit}{@render beforeSubmit()}{/if}
  {#if !asking && view.showStop}
    <button
      type="button"
      class="chat-send stop"
      data-conversation-stop={true}
      title="Stop turn"
      aria-label="Stop turn"
      onclick={intents.stop}
    ><span class="chat-send-fill" aria-hidden="true"></span></button>
  {/if}
  {#if asking || view.submit.active || view.submit.sending || !view.showStop}
    <ComposerSend
      label={view.submit.ariaLabel}
      title={view.submit.title}
      ready={view.submit.active || askCommitReady}
      sending={view.submit.sending}
      {asking}
      disabled={view.submit.disabled && !askCommitReady}
      attributes={{ "data-conversation-send": true, "data-conversation-sending": view.submit.sending ? true : undefined }}
      onclick={intents.send}
    />
  {/if}
</div>
