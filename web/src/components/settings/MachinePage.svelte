<script module lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  import { CHIEF_LABEL } from "../../../../server/shared/identity.ts";
  /* This page names what it removed, and the list says so once after it returns there. */
  let removedName = $state<string | null>(null);
  export const removedMachineName = () => removedName;
  export const forgetRemovedMachine = () => { removedName = null; };
</script>

<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import { settingsHref } from "../../lib/settings/address";
  import { machineRemovalText } from "../../lib/machines/logic/removal";
  import { worksAloneText } from "../../lib/machines/logic/worksAlone";
  import { ageText } from "../../lib/age";
  import { onDeviceClock } from "../../lib/serverClock";
  import { errorMessage } from "../../lib/ui";
  import { linkLabels } from "../../lib/markdownLinks";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import type { MachineWork } from "../../../../server/machines/contracts";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import AllowFolders from "./AllowFolders.svelte";
  import KeptWorkList from "./KeptWorkList.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  /* One machine: its facts, the work that must move first, then Remove in the form of Devices.
     A machine that is away has "This machine is gone" in its place. */
  let { machineId }: { machineId: string } = $props();
  const removal = createQuery(() => queries.machineRemoval(machineId));
  const machine = $derived(removal.data?.machine ?? null);
  let confirming = $state<"remove" | "gone" | null>(null);
  let sending = $state(false);
  let error = $state<unknown>(null);
  let destination = $state<string | null>(null);
  let name = $state("");

  const mode = $derived(!machine || machine.is_home ? null : machine.available || !machine.joined ? "remove" : "gone");
  const checking = $derived(machine?.check?.state === "checking");
  const chosen = $derived(machine?.destinations.find(other => other.machine_id === destination)
    ?? machine?.destinations.find(other => other.available) ?? machine?.destinations[0] ?? null);
  const text = $derived(machine ? machineRemovalText(machine, chosen) : null);
  const lastSeen = $derived.by(() => {
    if (!machine) return "";
    if (machine.available) return "Now";
    if (machine.last_seen_at_ms === null) return "Never";
    const age = ageText(onDeviceClock(machine.last_seen_at_ms), Date.now());
    return age.charAt(0).toUpperCase() + age.slice(1);
  });

  $effect(() => { if (machine) name = machine.name; });
  // The machine can answer, or stop answering, while the person reads the confirm.
  $effect(() => { if (confirming !== mode) confirming = null; });
  // The removal ends on the server, after the check of the machine.
  $effect(() => {
    if (!name || removal.data?.machine !== null) return;
    removedName = name;
    visit(settingsHref("machines"));
  });

  async function send(path: "remove" | "gone") {
    sending = true; error = null;
    try {
      await mutateJsonAndWaitForScreen(`/api/machines/${encodeURIComponent(machineId)}/${path}`, {
        method: "POST",
        ...(path === "gone" ? { body: { destination_machine_id: machine?.work.length ? chosen?.machine_id ?? null : null } } : {})
      });
      confirming = null;
      await removal.refetch();
    } catch (cause) { error = cause; }
    finally { sending = false; }
  }
  const workHref = (work: MachineWork) => work.kind === "schedule" ? settingsHref("schedules") : workspaceAddress(work.kind === "chief" ? { kind: "chief" } : { kind: work.kind, id: work.id });
  const workKind = (work: MachineWork) => [work.kind === "ticket" ? "Task" : work.kind === "manager" ? "Manager" : work.kind === "schedule" ? "Schedule" : CHIEF_LABEL, work.note].filter(Boolean).join(", ");
</script>

<SettingsPage title={machine?.name ?? "Machine"} parent={{ label: "Machines", href: settingsHref("machines") }}>
  <SettingsRead error={removal.error} hasData={removal.data !== undefined} onRetry={() => removal.refetch()} loadingText="Loading machine…">
    {#if machine && text}
      {#if machine.platform === "darwin"}<AllowFolders {machineId} name={machine.name} />{/if}
      <SettingsSection first>
        <SettingsRow label="System" value={{ text: machine.platform === "darwin" ? "Mac" : "Linux" }} rowId="machine:system" />
        <SettingsRow label="Status" value={{ text: !machine.joined ? "Did not join yet" : machine.available ? "Available" : "Away" }} rowId="machine:status" />
        {#if machine.joined}<SettingsRow label="Last seen" value={{ text: lastSeen }} description={machine.works_alone ? worksAloneText(machine.works_alone) : undefined} rowId="machine:last-seen" />{/if}
      </SettingsSection>
      {#if mode === "remove" && machine.work.length}
        <SettingsSection title="Move these first">
          {#each machine.work as work (work.kind + work.id)}
            <SettingsRow label={work.title} description={workKind(work)} href={workHref(work)} rowId={`machine:work:${work.id}`} />
          {/each}
        </SettingsSection>
      {/if}
      <SettingsSection>
        {#if mode === null}
          <SettingsRow label="Remove" description={text.remove} rowId="machine:remove" />
        {:else if mode === "remove"}
          <SettingsRow label="Remove" description={text.remove} rowId="machine:remove" stack={confirming !== null} error={error ? errorMessage(error) : null}>
            {#snippet control()}
              {#if confirming === "remove"}
                <!-- This button comes up under the pointer, so the second click of a double click on "Remove…" does nothing. -->
                <Button variant="ghost" disabled={sending} onclick={() => { confirming = null; error = null; }}>Cancel</Button>
                <Button class="machine-remove" disabled={sending} onclick={event => { if (event.detail <= 1) void send("remove"); }}>{sending ? "Removing…" : "Remove from Regular Staff"}</Button>
              {:else}
                <Button class="machine-remove" disabled={checking || machine.work.length > 0} onclick={() => { confirming = "remove"; error = null; }}>{checking ? "Removing…" : "Remove…"}</Button>
              {/if}
            {/snippet}
            {#snippet after()}
              {#if confirming}<!-- The confirm stands alone. -->
              {:else if checking}
                <p class="settings-note" role="status">{machine.name} looks for work that only it has. This can take some minutes.</p>
              {:else if machine.check?.state === "stopped"}
                <p class="machine-stopped" role="alert">Nothing was removed. {machine.check.error}</p>
              {:else if machine.check?.state === "kept"}
                <p class="machine-stopped" role="alert">Nothing was removed. This work is only on {machine.name}:</p>
                <KeptWorkList kept={machine.check.kept} count={machine.check.count} />
                <p class="settings-note">Push or copy it, or delete it on {machine.name}. Then remove again.</p>
              {/if}
            {/snippet}
          </SettingsRow>
        {:else}
          <SettingsRow label="This machine is gone" description="Only for a machine that is lost or broken. If it is asleep or off, turn it on instead." rowId="machine:gone" error={error ? errorMessage(error) : null}>
            {#snippet control()}
              {#if confirming === null}<Button class="machine-remove" onclick={() => { confirming = "gone"; error = null; }}>This machine is gone…</Button>{/if}
            {/snippet}
            {#snippet after()}
              {#if confirming === "gone"}
                <ul class="machine-gone">
                  {#each text.gone as line (line.lead)}<li><strong>{linkLabels(line.lead)}</strong>{linkLabels(line.rest)}</li>{/each}
                </ul>
                {#if machine.work.length}
                  <div class="machine-destination"><span>Move the work to</span>
                    {#if chosen}<ChoiceMenu label="Move the work to" value={chosen.machine_id} disabled={sending} onchange={value => destination = value}
                      options={machine.destinations.map(other => ({ value: other.machine_id, label: other.available ? other.name : `${other.name} (away)` }))} />{:else}<span>Add another machine first.</span>{/if}
                  </div>
                {/if}
                <div class="settings-actions machine-gone-actions">
                  <span class="machine-seen">Last seen: {lastSeen}</span>
                  <Button variant="ghost" disabled={sending} onclick={() => { confirming = null; error = null; }}>Cancel</Button>
                  <Button class="machine-remove" disabled={sending || (machine.work.length > 0 && !chosen)} onclick={event => { if (event.detail <= 1) void send("gone"); }}>{sending ? "Removing…" : "This machine is gone"}</Button>
                </div>
              {/if}
            {/snippet}
          </SettingsRow>
        {/if}
      </SettingsSection>
    {:else}
      <SettingsSection first><p class="settings-none">This machine is not on the Machines list. It may have been removed.</p></SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>

<style>
  :global(.button.machine-remove:not(:disabled)) { color:var(--accent-error); }
  .machine-stopped { margin:0; font-size:var(--type-small); line-height:1.45; color:var(--accent-error); overflow-wrap:anywhere; }
  .machine-gone { display:grid; gap:var(--space-2); margin:0; padding-left:var(--space-4); font-size:var(--type-small); line-height:1.45; color:var(--tone-secondary); overflow-wrap:anywhere; }
  .machine-gone strong { color:var(--tone-primary); font-weight:500; }
  .machine-destination { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); font-size:var(--type-small); color:var(--tone-secondary); }
  .machine-gone-actions { justify-content:flex-end; }
  .machine-seen { margin-right:auto; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
