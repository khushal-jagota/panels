<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  import { computer } from "../../desktop/computer";
  import { kept } from "../../lib/keptPage.svelte";
  import { onMount, tick } from "svelte";
  import { canShareHomeHere, returnedFromHomeSharing, startHomeSharing } from "../../desktop/homeSharing";
  import { copyToClipboard } from "../../lib/clipboard";
  import { COPIED_MARK_MS } from "../../lib/copiedMark";
  import { createQueries } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { mutateJson } from "../../lib/mutate";
  import { fetchJson } from "../../lib/api";
  import { MACHINE_ICONS, MACHINE_COLORS, type Machine, type MachineIcon, type MachineColor } from "../../lib/machines/contracts";
  import MachineStatus from "../machines/MachineStatus.svelte";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import WorkMoveDialog from "../machines/WorkMoveDialog.svelte";
  import ServerMoveDialog from "../machines/ServerMoveDialog.svelte";
  import { canMoveServerTo, serverMoveActive, serverMovePhaseText } from "../../lib/machines/logic/serverMove";
  import { loginNames, worksAloneText } from "../../lib/machines/logic/worksAlone";
  import { machinePresenceLabel } from "../../lib/ticketMachines";
  import type { PageMenuEntry } from "../../lib/pageHeader/contracts";
  import { settingsHref } from "../../lib/settings/address";
  import { machineStatus } from "../../lib/settings/statusText";
  import { saveFields } from "../../lib/settings/saveEdit";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import PageActionsMenu from "../pageHeader/PageActionsMenu.svelte";
  import KeptWorkList from "./KeptWorkList.svelte";
  import CloudComputersPage from "../cloud/CloudComputersPage.svelte";
  import CloudMachineRow from "../cloud/CloudMachineRow.svelte";
  import MachinePage, { forgetRemovedMachine, removedMachineName } from "./MachinePage.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";

  /** The page of one machine, where Remove is. */
  let { detail = null }: { detail?: string | null } = $props();
  $effect(() => { if (detail === null) return forgetRemovedMachine; });
  /* Machines: one row per machine with its mark, name and status, one "…" menu for what can be
     done with it, an inline edit form, and the Add a machine sheet that makes a join command. */
  const machines = createQuery(() => queries.machines());
  const knownMachines = $derived(machines.data?.machines ?? []);
  const healthQueries = createQueries(() => ({queries: knownMachines.map(machine => queries.executorHealth(machine.machine_id))}));
  const executorHealth = $derived(new Map(knownMachines.map((machine, index) => [machine.machine_id, healthQueries[index]?.data])));
  // The latest move of the server, shown on its target machine's row.
  const serverMove = createQuery(() => queries.serverMove());
  const workMoves = createQuery(() => queries.workMoves());
  const move = $derived(serverMove.data?.move ?? null);
  const moveMachineId = $derived(workMoves.data?.move_everything_machine_id ?? null);
  let moveDialog = $state<ServerMoveDialog | null>(null);
  let everythingDialog = $state<WorkMoveDialog | null>(null);
  let bossDialog = $state<WorkMoveDialog | null>(null);

  let editing = $state<string | null>(null);
  /** The machine as the form opened with it. */
  let opened: Machine | null = null;
  let name = $state("");
  let icon = $state<MachineIcon>("server");
  let color = $state<MachineColor>("jade");
  let saving = $state(false);
  let error = $state<string | null>(null);

  type JoinGrant = {machine_id: string; home_url: string; command: string; credential: string};
  let newName = $state("");
  let creating = $state(false);
  let addError = $state<string | null>(null);
  let grant = $state<JoinGrant | null>(null);
  let copied = $state<string | null>(null);
  /** The machines with their address part open. */
  const addresses = kept<string[]>("addresses", []);
  function keepAddress(id: string, open: boolean): void {
    if (addresses.value.includes(id) !== open) addresses.value = open ? [...addresses.value, id] : addresses.value.filter((other) => other !== id);
  }
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let sheet: SettingsSheet;
  let nameField = $state<HTMLInputElement | null>(null);
  // A machine joins at the home's Tailscale address. The Mac app with the home on this Mac sets it up.
  let share = $state(false);

  async function startAdding() {
    newName = ""; addError = null; grant = null; copied = null; share = false;
    sheet.open();
    await tick();
    nameField?.focus();
    try {
      const { home_address } = await fetchJson<{ home_address: string | null }>("/api/machines/home-address", { cache: "no-store" });
      share = home_address === null && await canShareHomeHere();
    } catch { /* The join command says what is wrong. */ }
    if (!share) return;
    await tick();
    sheet.focus();
  }
  onMount(() => { void returnedFromHomeSharing("computer").then((shared) => { if (shared) void startAdding(); }); });
  async function finishAdding() {
    // The credential goes with the sheet, so it is gone once the sheet has left.
    if (await sheet.close()) { grant = null; copied = null; }
  }
  async function createJoinCommand() {
    creating = true; addError = null;
    try {
      grant = await mutateJson<JoinGrant>("/api/machines/join-command", {method: "POST", body: {name: newName.trim()}});
      await tick();
      sheet.focus();
    } catch (cause) { addError = errorMessage(cause); }
    finally { creating = false; }
  }
  async function copy(label: string, text: string) {
    if (!await copyToClipboard(text)) return;
    copied = label;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { if (copied === label) copied = null; }, COPIED_MARK_MS);
  }
  /** Escape and the scrim close the name step, never the join steps: the credential is shown once. */
  function cancelAdding() { if (!creating && !grant) void finishAdding(); }

  const iconLabel = (option: MachineIcon) => option === "cloud" ? "Cloud machine" : option[0].toUpperCase() + option.slice(1);

  function menu(machine: Machine): PageMenuEntry[] {
    const entries: PageMenuEntry[] = [{ id: "edit", label: "Edit", run: () => edit(machine) }];
    if (canMoveServerTo(machine, move)) entries.push({ id: "move-server", label: "Move the server here", run: () => void moveDialog?.openDialog(machine) });
    if (moveMachineId === machine.machine_id) entries.push(
      { id: "move-everything", label: "Move everything", run: () => everythingDialog?.openDialog() },
      { id: "move-boss", label: "Move the Boss here", run: () => bossDialog?.openDialog() });
    if (!machine.is_home) entries.push({ id: "remove", label: "Remove…", run: () => { visit(settingsHref("machines", machine.machine_id)); } });
    return entries;
  }

  function edit(machine: Machine) {
    editing = machine.machine_id; opened = machine; name = machine.name; icon = machine.icon; color = machine.color; error = null;
  }
  async function save() {
    saving = true; error = null;
    try {
      await saveFields(`/api/machines/${encodeURIComponent(editing!)}`, {name, icon, color}, {name: opened!.name, icon: opened!.icon, color: opened!.color});
      editing = null;
    } catch (cause) {
      error = saveFailureText(cause, "Could not save. Regular Staff did not change this machine.", "form");
    }
    finally { saving = false; }
  }
  let endingLogins = $state(false);
  let loginsError = $state<string | null>(null);
  async function loginsEnded(machineId: string) {
    endingLogins = true; loginsError = null;
    try { await mutateJson(`/api/machines/${encodeURIComponent(machineId)}/logins-ended`, { method: "POST" }); }
    catch (cause) { loginsError = errorMessage(cause); }
    finally { endingLogins = false; }
  }
  function focus(node: HTMLInputElement) { node.focus({ preventScroll: true }); }
  function colorKeydown(event: KeyboardEvent) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = MACHINE_COLORS[(MACHINE_COLORS.indexOf(color) + step + MACHINE_COLORS.length) % MACHINE_COLORS.length];
    color = next;
    (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(`[data-machine-color="${next}"]`)?.focus();
  }
</script>

{#snippet symbol(option: MachineIcon)}<MachineSymbol icon={option} />{/snippet}

{#if detail === "cloud"}<CloudComputersPage />
{:else if detail !== null}
{#key detail}<MachinePage machineId={detail} />{/key}
{:else}
<SettingsPage title="Machines">
  {#snippet actions()}
    <Button variant="secondary" onclick={() => void startAdding()}>Add a machine</Button>
  {/snippet}
  <SettingsRead error={machines.error} hasData={machines.data !== undefined} onRetry={() => machines.refetch()} loadingText="Loading machines…">
    <SettingsSection first>
      {#each machines.data?.machines ?? [] as machine (machine.machine_id)}
        {@const status = machineStatus(machine)}
        {@const health = executorHealth.get(machine.machine_id)}
        {@const editingThis = editing === machine.machine_id}
        {@const presence = machine.is_home || !machine.joined || health?.presence === "refused" ? null : machinePresenceLabel(health, undefined, undefined, machine.name)}
        <SettingsRow label={machine.name} tag={machine.is_home ? "Home" : undefined} rowId={`machines:${machine.machine_id}`}>
          {#snippet lead()}
            <span class="machine-mark" data-machine-color={editingThis ? color : machine.color} data-machine-id={machine.machine_id}><MachineSymbol icon={editingThis ? icon : machine.icon} /></span>
          {/snippet}
          {#snippet description()}
            <div>{#if !machine.joined}{status.rest}{:else}{#if status.away}<span class="machine-away">Away</span>{:else}Available{/if}, {status.rest}{/if}</div>
            {#if machine.works_alone}<div data-works-alone>{worksAloneText(machine.works_alone)}</div>{/if}
            {#if presence}<div data-machine-presence>{presence}</div>{/if}
          {/snippet}
          {#snippet actions()}
            {#if !editingThis && moveMachineId === machine.machine_id}
              {@render everythingDialog?.status()?.()}
              {@render bossDialog?.status()?.()}
            {/if}
          {/snippet}
          {#snippet control()}
            {#if !editingThis}<PageActionsMenu label={`${machine.name} actions`} groups={[menu(machine)]} />{/if}
          {/snippet}
          {#snippet after()}
            {#if editingThis}
              <form class="settings-form machine-edit" onsubmit={(event) => { event.preventDefault(); void save(); }}>
                <label class="settings-field">Name<input class="settings-input" bind:value={name} required maxlength="80" disabled={saving} use:focus /></label>
                <div class="settings-field">Icon<ChoiceMenu label="Icon" wide value={icon} disabled={saving} icon={symbol} onchange={option => icon = option}
                  options={MACHINE_ICONS.map(option => ({ value: option, label: iconLabel(option) }))} /></div>
                <div class="settings-field">Color
                  <div class="machine-swatches" role="radiogroup" aria-label="Color">
                    {#each MACHINE_COLORS as option}
                      <button type="button" role="radio" data-machine-color={option} aria-label={option} aria-checked={color === option}
                        tabindex={color === option ? 0 : -1} disabled={saving} onclick={() => color = option} onkeydown={colorKeydown}><span></span></button>
                    {/each}
                  </div>
                </div>
                <div class="settings-actions">
                  <Button type="submit" variant="primary" disabled={saving || !name.trim()}>{saving ? "Saving…" : "Save"}</Button>
                  <Button variant="ghost" disabled={saving} onclick={() => editing = null}>Cancel</Button>
                </div>
                {#if error}<div class="machine-error" role="alert">{error}</div>{/if}
              </form>
            {:else}
              {#if machine.removal_problem}<p class="machine-error" role="alert">{machine.removal_problem}</p>{/if}
              {#if move?.target_machine_id === machine.machine_id}
                <div class="machine-move" class:machine-move--failed={move.phase === "failed"} role="status"
                  data-server-move-phase={move.phase} aria-busy={serverMoveActive(move)}>{serverMovePhaseText(move)}</div>
              {/if}
              {#if machine.server_address_command}
                <details class="machine-address" open={addresses.value.includes(machine.machine_id)} ontoggle={(event) => keepAddress(machine.machine_id, event.currentTarget.open)}>
                  <summary>Does Regular Staff have a new address?</summary>
                  <p>Then {machine.name} needs it too. Run this line there, in the account that runs Regular Staff:</p>
                  <pre class="settings-code">{machine.server_address_command}<Button variant="ghost" onclick={() => copy(machine.machine_id, machine.server_address_command!)} aria-label="Copy address command">{copied === machine.machine_id ? "Copied" : "Copy"}</Button></pre>
                </details>
              {/if}
              {#if !machine.is_home || health?.cleanup_uncertainties?.length}<MachineStatus machineId={machine.machine_id} {health} problemsOnly />{/if}
            {/if}
          {/snippet}
        </SettingsRow>
      {/each}
      <CloudMachineRow />
    </SettingsSection>
    {#if removedMachineName()}<p class="settings-note machine-removed" role="status">{removedMachineName()} removed</p>{/if}
    {#if machines.data?.removed_with_work.length}
      <SettingsSection title="Removed, but not finished">
        {#each machines.data.removed_with_work as machine (machine.machine_id)}
          <SettingsRow label={machine.name} rowId={`machines:removed:${machine.machine_id}`} description={machine.erase_error && !machine.count ? "Regular Staff stopped there, but could not delete everything." : machine.count ? "It came back and does no work. This is only there:" : undefined}>
            {#snippet lead()}<span class="machine-mark" data-machine-color={machine.color}><MachineSymbol icon={machine.icon} /></span>{/snippet}
            {#snippet after()}
              {#if machine.erase_error}
                <p class="machine-error" role="alert">{machine.erase_error}</p>
                {#if !machine.count}<p class="settings-note">Correct this on {machine.name}. It tries again every ten minutes, and then this row goes.</p>{/if}
              {/if}
              {#if machine.count}
                <KeptWorkList kept={machine.kept} count={machine.count} />
                <p class="settings-note">Push or copy it, or delete it on {machine.name}. Then {machine.name} removes the rest itself, and this row goes.</p>
              {/if}
              {#if machine.logins.length}
                <p class="settings-note">{machine.name} still has a copy of these logins: {loginNames(machine.logins)}. It deletes them if it runs again. If somebody else can have {machine.name}, end them at each service. Then press Done.</p>
                <div class="settings-actions"><Button variant="secondary" disabled={endingLogins} onclick={() => void loginsEnded(machine.machine_id)}>Done</Button></div>
                {#if loginsError}<p class="machine-error" role="alert">{loginsError}</p>{/if}
              {/if}
            {/snippet}
          </SettingsRow>
        {/each}
      </SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>
{/if}

<!-- The dialogs stand outside the rows, because a row hides its place for buttons while it is empty. -->
<ServerMoveDialog bind:this={moveDialog} />
{#if moveMachineId}
  <WorkMoveDialog bind:this={everythingDialog} targetMachineId={moveMachineId} everything trigger="apart" />
  <WorkMoveDialog bind:this={bossDialog} owner={{kind:"chief"}} targetMachineId={moveMachineId} trigger="apart" />
{/if}

<SettingsSheet bind:this={sheet} title={grant ? `Join ${newName.trim()} to Regular Staff` : "Add a machine"} wide={!!grant} scrimCancels onCancel={cancelAdding} data-add-machine>
  {#if share}
    <p>Other machines reach this {computer} through Tailscale. Regular Staff sets it up for you, and restarts once.</p>
    <div class="settings-actions">
      <Button variant="ghost" onclick={() => void finishAdding()}>Cancel</Button>
      <Button variant="primary" onclick={() => void startHomeSharing("computer")}>Continue</Button>
    </div>
  {:else if !grant}
    <form class="settings-form machine-add" onsubmit={(event) => { event.preventDefault(); void createJoinCommand(); }}>
      <label class="settings-field">Name<input class="settings-input" bind:this={nameField} bind:value={newName} required maxlength="80" disabled={creating} placeholder="Second machine" autocomplete="off" /></label>
      {#if addError}<div class="machine-error" role="alert">{addError}</div>{/if}
      <div class="settings-actions">
        <Button variant="ghost" disabled={creating} onclick={() => void finishAdding()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={creating || !newName.trim()}>{creating ? "Creating…" : "Create join command"}</Button>
      </div>
    </form>
  {:else}
    <p data-join-grant>Before sharing, check the home address. <strong>{grant.home_url}</strong></p>
    <div class="machine-step">
      <p>1. Sign in to Tailscale on {newName.trim()}, then run this command to download the official machine code:</p>
      <pre class="settings-code">{grant.command}<Button variant="ghost" onclick={() => copy("command", grant!.command)} aria-label="Copy command">{copied === "command" ? "Copied" : "Copy"}</Button></pre>
    </div>
    <div class="machine-step">
      <p>2. When it asks for the credential, paste this:</p>
      <pre class="settings-code" data-join-credential>{grant.credential}<Button variant="ghost" onclick={() => copy("credential", grant!.credential)} aria-label="Copy credential">{copied === "credential" ? "Copied" : "Copy"}</Button></pre>
      <p>This credential is shown once and cannot be shown again. Keep it private; replacing the credential revokes it.</p>
    </div>
    <div class="machine-step">
      <p>3. After the command finishes, remove its temporary script:</p>
      <pre class="settings-code">rm -- "$regular_staff_join_script"<Button variant="ghost" onclick={() => copy("cleanup", 'rm -- "$regular_staff_join_script"')} aria-label="Copy cleanup command">{copied === "cleanup" ? "Copied" : "Copy"}</Button></pre>
    </div>
    <div class="settings-actions"><Button variant="primary" onclick={() => void finishAdding()}>Done</Button></div>
  {/if}
</SettingsSheet>

<style>
  .machine-mark { display:flex; color:var(--machine-color); }
  .machine-removed { margin-top:var(--space-3); }
  .machine-away { color:var(--accent-attention); }
  .machine-move { font-size:var(--type-row); color:var(--tone-secondary); overflow-wrap:anywhere; }
  .machine-address { font-size:var(--type-small); color:var(--tone-secondary); }
  .machine-address summary { cursor:pointer; }
  .machine-address p { margin:var(--space-2) 0; }
  .machine-move--failed, .machine-error { color:var(--accent-error); }
  .machine-error { margin:0; font-size:var(--type-small); line-height:1.45; }
  .machine-edit { max-width:360px; }
  .machine-add { gap:var(--space-4); }
  .machine-swatches { display:flex; flex-wrap:wrap; gap:var(--space-1); margin-left:-7px; }
  .machine-swatches button { display:grid; place-items:center; width:30px; height:30px; padding:0; border:0; border-radius:var(--radius-md); background:none; cursor:pointer; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .machine-swatches button:hover:not(:disabled) { background:var(--state-step); } }
  .machine-swatches button:disabled { cursor:default; }
  .machine-swatches span { width:16px; height:16px; border-radius:50%; background:var(--machine-color); transition:box-shadow var(--motion-fast) var(--motion-ease); }
  .machine-swatches [aria-checked="true"] span { box-shadow:0 0 0 2px var(--surface-1), 0 0 0 3.5px var(--tone-secondary); }
  .machine-step { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-2); }
  @media (prefers-reduced-motion: reduce) { .machine-swatches span { transition:none; } }
</style>
