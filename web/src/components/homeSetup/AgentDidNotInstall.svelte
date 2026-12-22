<script lang="ts">
  /** Why an agent did not install, and the way on. */
  import type { WatchedAgent } from "../../lib/homeSetup/agentWatch.svelte";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { SIGN_IN_REQUEST_EVENT, type SignInRequest } from "../../lib/conversation/signInRequest";
  import Button from "../Button.svelte";
  import SettingsSheet from "../settings/SettingsSheet.svelte";

  let { onother }: { onother: () => void } = $props();
  let sheet: SettingsSheet;
  let agent = $state.raw<WatchedAgent | null>(null);
  export function open(failed: WatchedAgent): void { agent = failed; sheet.open(); }
  function another(): void { homeAgents.leave(agent!.key); void sheet.close(); onother(); }
  async function again(): Promise<void> {
    const detail: SignInRequest = { backendKey: agent!.key, machineId: null };
    await sheet.close();
    window.dispatchEvent(new CustomEvent<SignInRequest>(SIGN_IN_REQUEST_EVENT, { detail }));
  }
</script>

<SettingsSheet bind:this={sheet} title={`${agent?.label} did not install`} onCancel={() => void sheet.close()}>
  <p>{agent?.problem}</p>
  <div class="settings-actions">
    <Button onclick={another}>Use another agent</Button>
    <Button variant="primary" onclick={() => void again()}>Try again</Button>
  </div>
</SettingsSheet>
