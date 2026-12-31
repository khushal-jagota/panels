<script lang="ts">
  import { isAppProtocol } from "../../../../server/shared/appAddress";
  import { onDestroy } from "svelte";
  import { finishAgentSignIn, startAgentSignIn } from "../../lib/cloud/requests";
  import { lastPage, type SetupStep } from "../../lib/cloud/setupSteps";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";

  /* The sign-in of an agent for all cloud computers. Its last page can open on another device, so the
     person brings its address. If the home gets it by itself, the sheet goes on without it. */
  let { step, change, ondone }: { step: SetupStep & { kind: "address" }; change: (next: () => void) => void; ondone: () => void } = $props();
  let page = $state<string | null>(null);
  let pasted = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let gone = false;
  onDestroy(() => { gone = true; });

  async function open(): Promise<void> {
    if (busy) return;
    busy = true;
    // A browser opens a page only on the press itself. The Mac app opens it outside, and needs its address first.
    const inApp = isAppProtocol(location.protocol);
    const tab = inApp ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const address = await startAgentSignIn(step.key);
      if (gone) { tab?.close(); return; }
      if (tab) tab.location.href = address;
      else if (inApp) window.open(address);
      change(() => { page = address; pasted = ""; error = null; });
    } catch (problem) {
      tab?.close();
      if (!gone) change(() => { error = errorMessage(problem); });
    } finally { busy = false; }
  }
  async function connect(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const address = pasted.trim();
    if (busy || page === null || !address) return;
    const found = lastPage(address, page);
    if (found === "wrong") return change(() => { error = "This is not the address of the last page. Copy it again."; });
    if (found === "not_approved") return change(() => { page = null; pasted = ""; error = "You did not approve. Nothing changed."; });
    busy = true;
    try {
      await finishAgentSignIn(step.key, address);
      if (!gone) ondone();
    } catch (problem) {
      // The home takes an address once, so the person starts again.
      if (!gone) change(() => { page = null; pasted = ""; error = errorMessage(problem); });
    } finally { busy = false; }
  }
</script>

{#if error ?? step.problem}<p class="error" role="alert">{error ?? step.problem}</p>{/if}
{#if page === null}
  <Button variant="primary" class="wide" disabled={busy} onclick={() => void open()}>Sign in with {step.company} ↗</Button>
  <small>Once, for all your cloud computers.</small>
{:else}
  <p>When the last page does not load, copy its address and paste it here.</p>
  <form onsubmit={event => void connect(event)}>
    <label class="settings-field">Address of the last page<input class="settings-input" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={pasted} /></label>
    <button type="submit" class="button button--primary wide" disabled={busy || !pasted.trim()}>Connect</button>
  </form>
  <small><a href={page} target="_blank" rel="noopener noreferrer">Open the page again ↗</a></small>
{/if}
