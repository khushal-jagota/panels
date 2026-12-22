<script module lang="ts">
  import type { BackendSnapshot } from "../../lib/conversation/wire";
  /** One machine the sheet can act on. An away machine is listed but not ticked. */
  export type SheetChoice = { machineId: string; name: string; available: boolean; snapshot: BackendSnapshot };
</script>

<script lang="ts">
  /* One sheet signs a backend in, out, or in with another account on each ticked machine in
   * turn. Every step names its machine, so a person approving a code knows which machine it
   * signs in. A sheet that goes away, in any way, stops: no waiting machine is touched, and a
   * sign-in still in progress is cancelled. */
  import { onDestroy } from "svelte";
  import Button from "../Button.svelte";
  import BackendSignInBlock from "../conversation/BackendSignInBlock.svelte";
  import { openDialog, closeDialog, POP_AWAY } from "../../lib/motion/presence";
  import { signInIsPending } from "../../lib/conversation/backendSignIn";
  import {
    BackendSignInSheet,
    type SheetAction,
    type SheetPorts,
    type SheetState,
    type SheetStep
  } from "../../lib/conversation/backendSignInSheet";
  import type { ConversationBackendKey } from "../../lib/conversation/wire";

  let { ports }: { ports: SheetPorts } = $props();
  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let backend = $state<{ key: ConversationBackendKey; label: string } | null>(null);
  let action = $state<SheetAction>("sign_in");
  let choices = $state<SheetChoice[]>([]);
  let ticked = $state<Record<string, boolean>>({});
  let progress = $state<SheetState | null>(null);
  let sheet: BackendSignInSheet | null = null;

  /** `tick` names the machines ticked at first. Without it, every available machine is. */
  export function open(next: { key: ConversationBackendKey; label: string }, nextAction: SheetAction, nextChoices: SheetChoice[],
    tick?: ReadonlySet<string>): void {
    if (dialog.open) return;
    stop();
    backend = next;
    action = nextAction;
    choices = nextChoices;
    ticked = Object.fromEntries(nextChoices.map(choice =>
      [choice.machineId, choice.available && (tick === undefined || tick.has(choice.machineId))]));
    progress = null;
    openDialog(dialog, { away: POP_AWAY });
  }

  function start(): void {
    if (backend === null) return;
    const machines = choices.filter(choice => ticked[choice.machineId])
      .map(({ machineId, name }) => ({ machineId, name }));
    sheet = new BackendSignInSheet(backend.key, backend.label, action, machines, ports, next => { progress = next; });
    progress = sheet.current();
    void sheet.run();
  }

  function stop(pageGone = false): void {
    sheet?.leave(pageGone);
    sheet = null;
  }
  // Back in the browser and a change of page remove the sheet without a press on Close.
  onDestroy(() => stop(true));

  function close(): void {
    stop();
    void closeDialog(dialog, { away: POP_AWAY });
  }

  const title = $derived(backend === null ? "" : action === "sign_in" ? `Sign in to ${backend.label}`
    : action === "sign_out" ? `Sign out of ${backend.label}` : `Sign in to ${backend.label} with another account`);
  const anyTicked = $derived(choices.some(choice => ticked[choice.machineId]));

  function stepLine(step: SheetStep): string {
    if (step.status === "queued") return "Waiting";
    if (step.status === "signing_out") return "Signing out…";
    if (step.status === "signing_in") return "Signing in";
    return step.detail ?? (step.status === "done" ? "Done." : "Did not finish.");
  }
</script>

<dialog bind:this={dialog} aria-labelledby={heading} oncancel={event => { event.preventDefault(); close(); }}
  onclose={event => { if (!event.currentTarget.open) stop(); }} data-backend-sign-in-sheet>
  <h2 id={heading}>{title}</h2>
  {#if progress === null}
    <p>
      {action === "sign_out" ? "Signs out on each ticked machine."
        : action === "switch" ? "Signs out, then signs in again on each ticked machine. Choose the new account on the sign-in page."
        : choices.length === 1 ? `Signs in on ${choices[0]!.name}.`
        : "Each machine keeps its own login, so Regular Staff signs in on each ticked machine in turn."}
    </p>
    {#if choices.length === 0}
      <p>No machine runs {backend?.label} with a sign-in Regular Staff can drive.</p>
    {:else}
      <ul class="machines">
        {#each choices as choice (choice.machineId)}
          <li>
            <label>
              <input type="checkbox" bind:checked={ticked[choice.machineId]} disabled={!choice.available}
                data-backend-sign-in-machine={choice.machineId} />
              <span>{choice.name}</span>
              {#if !choice.available}<span class="note">away</span>{/if}
            </label>
          </li>
        {/each}
      </ul>
    {/if}
    <footer>
      <Button onclick={close}>Cancel</Button>
      <Button variant="primary" disabled={!anyTicked} onclick={start} data-backend-sign-in-sheet-start>Start</Button>
    </footer>
  {:else}
    <ol class="steps">
      {#each progress.steps as step, index (step.machineId)}
        {@const choice = choices.find(item => item.machineId === step.machineId)}
        <li class="step" data-step-status={step.status} data-backend-sign-in-step={step.machineId}>
          <span class="step-name">{step.name}{progress.steps.length > 1 ? ` (${index + 1} of ${progress.steps.length})` : ""}</span>
          <span class="step-line" class:failed={step.status === "failed"}>{stepLine(step)}</span>
          {#if progress.current === index && choice}
            {#if signInIsPending(progress.signIn.signIn)}
              <BackendSignInBlock label={backend?.label ?? ""} backendKey={choice.snapshot.backend_key} state={progress.signIn}
                onCancel={() => sheet?.cancelSignIn()} onSubmit={text => sheet?.submit(text)} />
            {:else}
              <span class="step-line" role="status">Starting on {step.name}…</span>
            {/if}
          {/if}
        </li>
      {/each}
    </ol>
    <footer>
      <Button variant={progress.finished ? "primary" : "secondary"} onclick={close} data-backend-sign-in-sheet-close>
        {progress.finished ? "Done" : "Close"}
      </Button>
    </footer>
  {/if}
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; overflow-wrap:anywhere; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .machines, .steps { list-style:none; margin:var(--space-3) 0 0; padding:0; display:grid; gap:var(--space-2); }
  .machines label { display:flex; align-items:center; gap:var(--space-2); cursor:pointer; }
  .machines input { accent-color:var(--tone-strong); width:16px; height:16px; margin:0; }
  .note { font-size:var(--type-small); color:var(--tone-tertiary); }
  .step { display:grid; gap:var(--space-1); padding:var(--space-2) 0; border-top:var(--border-hairline) solid var(--border-color); }
  .step:first-child { border-top:none; }
  .step-name { font-weight:var(--weight-title); color:var(--tone-strong); }
  .step-line { font-size:var(--type-small); color:var(--tone-tertiary); }
  .step-line.failed { color:var(--accent-error); }
  footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
</style>
