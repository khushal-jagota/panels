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
  import SettingsSheet from "./SettingsSheet.svelte";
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
  let frame: SettingsSheet;
  let backend = $state<{ key: ConversationBackendKey; label: string } | null>(null);
  let action = $state<SheetAction>("sign_in");
  let choices = $state<SheetChoice[]>([]);
  let ticked = $state<Record<string, boolean>>({});
  let progress = $state<SheetState | null>(null);
  let sheet: BackendSignInSheet | null = null;

  /** `tick` names the machines ticked at first. Without it, every available machine is. */
  export function open(next: { key: ConversationBackendKey; label: string }, nextAction: SheetAction, nextChoices: SheetChoice[],
    tick?: ReadonlySet<string>): void {
    if (frame.isOpen()) return;
    stop();
    backend = next;
    action = nextAction;
    choices = nextChoices;
    ticked = Object.fromEntries(nextChoices.map(choice =>
      [choice.machineId, choice.available && (tick === undefined || tick.has(choice.machineId))]));
    progress = null;
    frame.open();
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
    void frame.close();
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

<SettingsSheet bind:this={frame} {title} onCancel={close} onClosed={stop} data-backend-sign-in-sheet>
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
            <label class:away={!choice.available}>
              <input type="checkbox" bind:checked={ticked[choice.machineId]} disabled={!choice.available}
                data-backend-sign-in-machine={choice.machineId} />
              <span>{choice.name}</span>
              {#if !choice.available}<small>away</small>{/if}
            </label>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="settings-actions">
      <Button variant="ghost" onclick={close}>Cancel</Button>
      <Button variant="primary" disabled={!anyTicked} onclick={start} data-backend-sign-in-sheet-start>Start</Button>
    </div>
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
    <div class="settings-actions">
      <Button variant={progress.finished ? "primary" : "secondary"} onclick={close} data-backend-sign-in-sheet-close>
        {progress.finished ? "Done" : "Close"}
      </Button>
    </div>
  {/if}
</SettingsSheet>

<style>
  .machines, .steps { list-style:none; margin:0; padding:0; display:grid; }
  .machines { margin:0 -10px; }
  .machines label { display:flex; align-items:center; gap:var(--space-3); min-height:36px; padding:var(--space-1) 10px; border-radius:var(--radius-md); font-size:var(--type-body); cursor:pointer; }
  .machines label:not(.away):hover { background:var(--state-step); }
  .machines label.away { color:var(--tone-faint); cursor:default; }
  .machines small { margin-left:auto; font-size:var(--type-small); color:var(--tone-tertiary); }
  .machines input { appearance:none; flex:none; width:16px; height:16px; margin:0; border:1.5px solid var(--tone-tertiary); border-radius:var(--radius-sm); cursor:inherit; }
  .machines input:checked { border-color:transparent; background:var(--button-primary-fill); }
  .machines input:checked::after { content:""; display:block; width:8px; height:4px; margin:4px auto; border:solid var(--button-primary-ink); border-width:0 0 1.75px 1.75px; transform:rotate(-45deg); }
  .machines input:disabled { border-color:var(--tone-faint); }
  .steps { gap:var(--space-4); }
  .step { display:grid; gap:var(--space-1); }
  .step-name { font-size:var(--type-row); font-weight:500; color:var(--tone-strong); }
  .step-line { font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); }
  .step-line.failed { color:var(--accent-error); }
</style>
