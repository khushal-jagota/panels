<script lang="ts">
  import type { ConnectionAccount, ConnectionPermission } from "../../../../server/shared/connections";
  import Button from "../Button.svelte";
  import { letPeopleRead, signInAgain, changePermissions, disconnect, disconnectQuestion, PERMISSION_LABEL } from "../../lib/connections/connect";
  import { sayLoginNotEnded } from "../../lib/connections/loginNotEnded";
  import { nextChoice } from "../../lib/connections/nextChoice";
  import { connectionProblem } from "../../lib/connections/problem";
  import type { Snippet } from "svelte";
  import ApprovedScripts from "./ApprovedScripts.svelte";
  import DangerButton from "./DangerButton.svelte";
  import Fold from "./Fold.svelte";
  import { selfImprovingStaffIsShown } from "../../lib/memory/shown";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";
  import LearnFromAccount from "./LearnFromAccount.svelte";
  import ToolChoices from "./ToolChoices.svelte";

  let { account, start, old }: { account: ConnectionAccount; /** Stands across from Disconnect. */ start?: Snippet; /** The old copy of this service, above Disconnect. */ old?: Snippet } = $props();
  const CHOICES: ReadonlyArray<{ value: ConnectionPermission; tip: string }> = [
    { value: "none", tip: "Agents use every tool without asking" },
    { value: "changes", tip: "Reading runs. Changes and deletes ask." },
    { value: "custom", tip: "Choose for each tool" },
  ];
  /** Pressed, and not yet in what the home says. */
  let pressed = $state<ConnectionPermission | null>(null);
  let error = $state<string | null>(null);
  let leaving = $state(false);
  const shown = $derived(pressed ?? account.permission);
  const at = $derived(CHOICES.findIndex(choice => choice.value === shown));
  let group: HTMLElement;
  $effect(() => { if (account.permission === pressed) pressed = null; });

  async function choose(permission: ConnectionPermission): Promise<void> {
    if (permission === shown) return;
    pressed = permission;
    error = null;
    try { await changePermissions(account.account_id, { permission }); }
    catch (problem) { if (pressed === permission) pressed = null; error = connectionProblem(problem); }
  }
  function keydown(event: KeyboardEvent): void {
    const next = nextChoice(event.key, at, CHOICES.length);
    if (next === null) return;
    event.preventDefault();
    group.querySelectorAll<HTMLElement>("button")[next]?.focus();
    void choose(CHOICES[next]!.value);
  }
  async function leave(): Promise<void> {
    leaving = true;
    error = null;
    try { if ((await disconnect(account.account_id)).ended === false) sayLoginNotEnded(account.service); }
    catch (problem) { error = connectionProblem(problem); leaving = false; }
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div bind:this={group} class="permission" role="radiogroup" aria-label="Permissions" onkeydown={keydown} data-connection-permission={shown}>
  <span class="thumb" style:transform={`translateX(${at * 100}%)`}></span>
  {#each CHOICES as choice (choice.value)}
    <button type="button" role="radio" class="permission-choice" aria-checked={choice.value === shown} tabindex={choice.value === shown ? 0 : -1}
      title={choice.tip} onclick={() => void choose(choice.value)}>{PERMISSION_LABEL[choice.value]}</button>
  {/each}
</div>
{#if account.service === "imessage" && account.state === "active"}
  <Button class="wide" onclick={() => signInAgain(account)}>Mac permissions</Button>
{/if}
<Fold open={shown === "custom"}><ToolChoices {account} /></Fold>
<Fold open={account.scripts.length > 0}><ApprovedScripts {account} /></Fold>
{#if $selfImprovingStaffIsShown}<LearnFromAccount {account} />{/if}
{#if account.people_reads !== undefined}
  <div class="people">
    <SettingsSwitchRow label="Let People read this account" rowId={`people:${account.account_id}`} checked={account.people_reads}
      description={`Everyone you wrote to in the last year gets a page.${account.service === "gmail" ? " People also reads the addresses you send from." : ""} People reads nothing until you turn this on.`}
      save={on => letPeopleRead(account.account_id, on)} />
  </div>
{/if}
{@render old?.()}
{#if error}<p class="permission-error" role="alert">{error}</p>{/if}
<div class="permission-foot">
  <span>{@render start?.()}</span>
  <DangerButton label="Disconnect" question={disconnectQuestion(account)} busy={leaving ? "Disconnecting…" : null} onconfirm={() => void leave()} />
</div>

<style>
  .people { margin:var(--space-2) calc(-1 * var(--page-card-pad)) 0; }
  .permission { position:relative; display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); padding:3px; border-radius:10px; background:var(--surface-recessed); }
  .thumb { position:absolute; top:3px; bottom:3px; left:3px; width:calc((100% - 6px) / 3); border-radius:var(--radius-md); background:var(--popover-choice-fill); box-shadow:var(--popover-choice-shadow); transition:transform var(--motion-slow) var(--motion-ease); }
  .permission-choice { position:relative; min-width:0; height:28px; padding:0 var(--space-1); border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font-family:var(--font-ui); font-size:var(--type-small); cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; transition:color var(--motion-base) var(--motion-ease); }
  .permission-choice:is(:hover, [aria-checked="true"]) { color:var(--tone-strong); }
  .permission-choice:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  .permission-foot { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); margin-top:var(--space-3); }
  .permission-error { margin:var(--space-2) 0 0; font-size:var(--type-small); color:var(--accent-error); }
  @media (max-width:720px) { .permission-choice { height:38px; line-height:1.2; white-space:normal; } }
  @media (prefers-reduced-motion:reduce) { .thumb, .permission-choice { transition:none; } }
</style>
