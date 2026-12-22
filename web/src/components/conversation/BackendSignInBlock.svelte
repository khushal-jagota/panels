<script lang="ts">
  /* One machine's sign-in while it runs, inside the sign-in sheet: the page to open and the
   * code to enter there, or the box for what that page gives back. It also says how a sign-in
   * that settled here ended. Nothing is drawn while no sign-in is in progress. */
  import Button from "../Button.svelte";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import { signInIsPending, signInOutcome } from "../../lib/conversation/backendSignIn";
  import type { SignInPageState } from "../../lib/conversation/backendSignInSession";

  let { label, backendKey, state: signInState, onCancel, onSubmit }: {
    label: string;
    backendKey: string;
    state: SignInPageState;
    onCancel: () => void;
    onSubmit: (returnUrl: string) => void;
  } = $props();

  let returnUrl = $state("");
  /** The pasted address belongs to one waiting session. A sign-in that moves on, or a new
   *  one, starts with an empty box rather than an old OAuth return address. */
  const waitingSession = $derived(signInState.signIn?.state === "awaiting_return_url"
    ? signInState.signIn.session_id : null);
  let returnUrlSession: string | null = null;
  $effect(() => {
    if (waitingSession === returnUrlSession) return;
    returnUrlSession = waitingSession;
    returnUrl = "";
  });
  let copied = $state(false);
  async function copyCode(code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
      setTimeout(() => (copied = false), COPIED_MARK_MS);
    } catch {
      copied = false;
    }
  }
</script>

{#if signInState.signIn !== null || signInState.error}
  {@const signIn = signInState.signIn}
  {@const outcome = signInOutcome(signIn, label)}
  <div class="sign-in" data-backend-sign-in={backendKey}>
    {#if signIn?.state === "pending"}
      {#if signIn.user_code}
        <p class="sign-in-step">Open the sign-in page and enter this code.</p>
        <div class="sign-in-code">
          <b data-backend-sign-in-code>{signIn.user_code}</b>
          <Button variant="ghost" onclick={() => void copyCode(signIn.user_code ?? "")} data-backend-sign-in-copy>
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      {:else}
        <p class="sign-in-step">Open the sign-in page and approve this machine.</p>
      {/if}
      <div class="sign-in-actions">
        <Button variant="primary" href={signIn.verification_url ?? "#"} target="_blank" rel="noreferrer noopener"
          data-backend-sign-in-url>Open sign-in page</Button>
        <Button disabled={signInState.busy} onclick={onCancel} data-backend-sign-in-cancel={backendKey}>Cancel</Button>
      </div>
    {:else if signIn?.state === "awaiting_return_url"}
      {@const pastesCode = signIn.paste === "code"}
      <p class="sign-in-step">
        {pastesCode
          ? "Open the sign-in page and sign in. It then shows a code: paste it here."
          : "Open the sign-in page and sign in. The browser ends on an address Regular Staff needs: paste it here."}
      </p>
      <Button variant="primary" href={signIn.verification_url ?? "#"} target="_blank" rel="noreferrer noopener"
        data-backend-sign-in-url>Open sign-in page</Button>
      <form class="sign-in-return" onsubmit={(event) => { event.preventDefault(); onSubmit(returnUrl.trim()); }}
        data-backend-sign-in-return={backendKey}>
        <label>
          {pastesCode ? "Code" : "Return address"}
          <input type={pastesCode ? "text" : "url"} required autocomplete="off" spellcheck="false"
            bind:value={returnUrl} data-backend-sign-in-return-url />
        </label>
        <div class="sign-in-actions">
          <Button variant="primary" type="submit" disabled={signInState.busy || returnUrl.trim() === ""}
            data-backend-sign-in-submit={backendKey}>Submit</Button>
          <Button disabled={signInState.busy} onclick={onCancel} data-backend-sign-in-cancel={backendKey}>Cancel</Button>
        </div>
      </form>
    {/if}
    {#if outcome && !signInIsPending(signIn)}
      <p class="sign-in-outcome" data-backend-sign-in-outcome>{outcome}</p>
    {/if}
    {#if signInState.error}
      <p class="error" role="alert">{signInState.error}</p>
    {/if}
  </div>
{/if}

<style>
  .sign-in { padding: var(--space-3) 0 var(--space-1); display: flex; flex-direction: column; gap: var(--space-3); align-items: flex-start; }
  .sign-in-step { margin: 0; color: var(--tone-secondary); }
  .sign-in-code { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; }
  .sign-in-code b { font-family: var(--font-mono); font-size: 1.75rem; font-weight: 600; letter-spacing: 0.08em; color: var(--tone-strong); user-select: all; }
  .sign-in-outcome { margin: 0; font-size: var(--type-small); color: var(--tone-tertiary); }
  .sign-in-return { display: flex; flex-direction: column; gap: var(--space-2); align-items: flex-start; width: 100%; }
  .sign-in-return label { display: flex; flex-direction: column; gap: var(--space-1); width: 100%; font-size: var(--type-small); color: var(--tone-tertiary); }
  .sign-in-return input { width: 100%; font: inherit; color: var(--tone-primary); background: var(--surface-input); border: var(--border-hairline) solid var(--border-color); border-radius: var(--radius-md); padding: var(--space-2) var(--space-3); }
  .sign-in-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  .error { margin: 0; font-size: var(--type-small); color: var(--accent-error); }
</style>
