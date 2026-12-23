<script lang="ts">
  import { CHIEF_LABEL } from "../../../../server/shared/identity.ts";
  import { linkLabels } from "../../lib/markdownLinks";
  import { createQueries, createQuery } from "@tanstack/svelte-query";
  import { queryClient } from "../../lib/queryClient";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName, measuredContact, machinePresenceLabel, machineTicketActivityLabel, machineVersionDescription, type MachineStatus, type MachineTicketFacts } from "../../lib/ticketMachines";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import { machineUpdateStatusLabel, machineUpdateNeedsAttention } from "../../lib/machines/machineUpdateStatus";
  // Show what the Ticket is doing while its machine is away.
  let { health, ticket, machineId, savedName, problemsOnly = false }: { health?: MachineStatus; ticket?: MachineTicketFacts; machineId?: string; savedName?: string | null; problemsOnly?: boolean } = $props();
  const machines = createQuery(() => queries.machines(), () => queryClient);
  const name = $derived(machineName(ticket?.locale, machineId, machines.data?.machines, savedName));
  const refusal = $derived(health?.presence === "refused" ? health.refusal ?? null : null);
  const presenceLabel = $derived(problemsOnly ? null : machinePresenceLabel(health, undefined, undefined, name));
  const ticketLabel = $derived(ticket ? machineTicketActivityLabel(health, ticket, name) : null);
  const update = $derived(health?.update);
  const records = $derived(health?.cleanup_uncertainties ?? []);
  const recordTickets = createQueries(() => ({ queries: records.map(item => ({...queries.workspaceTicket(item.ticket_id), enabled: Boolean(item.ticket_id)})) }), () => queryClient);
  const recordManagers = createQueries(() => ({ queries: records.map(item => ({...queries.managerTitle(item.agent?.id ?? ""), enabled: item.agent?.kind === "manager"})) }), () => queryClient);
  // A record can outlive the Ticket's time on this machine. Settings shows it. Another Ticket's page does not.
  const cleanup = $derived(records.map((item, index) => {
    const record = recordTickets[index]?.data;
    const movedTo = machineId && record?.machine_id && record.machine_id !== machineId ? machineName(record.locale, record.machine_id, machines.data?.machines) : null;
    if (item.agent?.kind === "chief") return { ...item, title: CHIEF_LABEL, href: workspaceAddress({kind:"chief"}), movedTo };
    if (item.agent?.kind === "manager") return { ...item, title: recordManagers[index]?.data?.title ?? "Manager", href: workspaceAddress({kind:"manager",id:item.agent.id}), movedTo };
    return { ...item, title: record?.title ?? "Affected Worker", href: workspaceAddress({kind:"ticket",id:item.ticket_id}), movedTo };
  }).filter(item => !ticket || item.movedTo === null));
  const legacyCleanup = $derived(health?.legacy_cleanup_notice);
</script>

{#if update || refusal || presenceLabel || cleanup.length || legacyCleanup}
  <div class="machine-status" class:needs-attention={Boolean(refusal) || cleanup.length > 0 || Boolean(legacyCleanup) || machineUpdateNeedsAttention(update)} data-machine-status={refusal ? "refused" : update?.phase ?? health?.presence} role="status">
    {#if update}
      <span class="machine-status-title">{machineUpdateStatusLabel(update, name)}</span>
      <span class="machine-version">Target {update.target_revision.slice(0, 12)}</span>
      {#if update.detail}<span class="machine-contact">{update.detail}</span>{/if}
    {/if}
    {#if refusal}
      <span class="machine-status-title">{name} {refusal.reason}</span>
      {#if refusal.peer_identity}<span class="machine-version">{name}: {machineVersionDescription(refusal.peer_identity)}</span>{/if}
      <span class="machine-version">Server: {machineVersionDescription(refusal.server_identity)}</span>
      <span class="machine-contact">Last refusal: {new Date(refusal.refused_at_ms).toLocaleString()}. {name} is not connected.</span>
    {:else if presenceLabel}
      {#if ticketLabel}<span class="machine-status-title" data-machine-ticket-activity>{ticketLabel}</span>{/if}
      <span class="machine-contact" data-machine-presence>{presenceLabel}</span>
    {/if}
    {#each cleanup as item}
      <span class="machine-status-title" data-worker-cleanup-notice>{item.movedTo ? `An old process may still run on ${name}` : "Cleanup not proven"}</span>
      <span class="machine-contact"><a href={item.href}>{linkLabels(item.title)}</a>{#if item.movedTo}{" "}now runs on {item.movedTo}. {name} reports{/if}: {item.reason}</span>
    {/each}
    {#if legacyCleanup}<span class="machine-contact" data-worker-cleanup-notice>{legacyCleanup}</span>{/if}
    {#if !problemsOnly}<span class="machine-contact">{measuredContact(health)}</span>{/if}
  </div>
{/if}

<style>
  .machine-status { display:flex; flex-direction:column; gap:var(--space-1); padding:var(--space-3); font-size:var(--type-sm); line-height:1.5; overflow-wrap:anywhere; }
  .needs-attention { border-radius:var(--radius-md); background:var(--accent-surface); }
  .machine-status-title { color:var(--text-strong); font-weight:660; }
  .machine-version { color:var(--text-default); }
  .machine-contact { color:var(--text-muted); }
  .machine-contact a { color:var(--link-ink); text-decoration:underline; text-decoration-color:var(--link-underline); text-decoration-thickness:1px; text-underline-offset:0.2em; border-radius:2px; box-shadow:0 0 0 2px transparent; transition:color var(--motion-fast) var(--motion-ease), text-decoration-color var(--motion-fast) var(--motion-ease), background-color var(--motion-fast) var(--motion-ease), box-shadow var(--motion-fast) var(--motion-ease); }
  .machine-contact a:hover { color:var(--link-hover-ink); text-decoration-color:transparent; background-color:var(--link-hover-block); box-shadow:0 0 0 2px var(--link-hover-block); }
</style>
