<script module lang="ts">
  import { CHIEF_LABEL } from "../../../server/shared/identity.ts";
  import { createContext } from "svelte";
  // The menu that asks can unmount before the answer arrives, so the Stage holds the dialog.
  export const [managerDeletion, provideManagerDeletion] = createContext<(id: string) => void>();
</script>

<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { onDestroy, tick } from "svelte";
  import type { ManagerDeletionPreview } from "../../../server/managers/contracts";
  import { fetchJson, PlannerFetchError } from "../lib/api";
  import { mutateJson } from "../lib/mutate";
  import { leaveDeletedManager, leaveDeletedTicket } from "../lib/pageMove/returnPlace";
  import { managerDeleteWarning } from "../lib/settings/statusText";
  import { openDialog, closeDialog, POP_AWAY } from "../lib/motion/presence";
  import { closesWithBack } from "../lib/pageMove/travel.svelte";
  import type { ManagersResponse, ManagerSummary } from "../lib/types";
  import Button from "./Button.svelte";

  type Facts = { title: string; open: number; done: number; others: ManagerSummary[]; blocks: ManagerDeletionPreview["blocks"]; confirmation: string };

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  // Closing and reopening the same Manager starts a different preview.
  type Opening = { id: string };
  let current: Opening | null = null;
  onDestroy(() => { current = null; });
  let facts = $state.raw<Facts | null>(null);
  let pending = $state<string | null>(null);
  let message = $state<string | null>(null);
  let fate = $state<"move" | "delete">("move");
  let holder = $state("chief");

  const total = $derived(facts ? facts.open + facts.done : 0);
  const removesTickets = $derived(fate === "delete" && total > 0);
  const tickets = (count: number, kind = "") => `${count} ${kind ? kind + " " : ""}${count === 1 ? "task" : "tasks"}`;
  const ticketFacts = $derived(!facts ? "" : facts.open && facts.done ? `It has ${facts.open} unfinished and ${facts.done} done tasks.`
    : facts.open ? `It has ${tickets(facts.open, "unfinished")}.` : `It has ${tickets(facts.done, "done")}.`);

  const NAMED_BLOCKS = 3;
  const blockedNames = $derived.by(() => {
    const blocks = facts?.blocks ?? [];
    const rest = blocks.length - NAMED_BLOCKS;
    return blocks.slice(0, NAMED_BLOCKS).map(block => `“${linkLabels(block.title)}”`).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
  });

  export function open(id: string): void {
    if (dialog.open) return;
    current = { id };
    fate = "move";
    holder = "chief";
    message = null;
    facts = null;
    pending = "Checking Manager…";
    openDialog(dialog, { away: POP_AWAY });
    void read(current);
  }

  function cancel(): void {
    if (pending !== null && facts !== null) return;
    current = null;
    void closeDialog(dialog, { away: POP_AWAY });
  }

  async function read(opening: Opening): Promise<boolean> {
    try {
      const [all, deletion] = await Promise.all([
        fetchJson<ManagersResponse>("/api/managers?detail=full", { cache: "no-store", transport: "http" }),
        fetchJson<ManagerDeletionPreview>(
          `/api/managers/${encodeURIComponent(opening.id)}/deletion`, { cache: "no-store", transport: "http" })
      ]);
      if (current !== opening) return false;
      // A delete shows only what its confirmation covers, all from one read.
      const { title, open, done } = deletion;
      const others = all.managers.filter(item => item.id !== opening.id && !item.settled);
      if (holder !== "chief" && !others.some(item => item.id === holder)) holder = "chief";
      facts = { title, open, done, others, blocks: deletion.blocks, confirmation: deletion.confirmation };
    } catch (error) {
      if (current !== opening) return false;
      if (error instanceof PlannerFetchError && error.code === "not_found") return false;
      message = refusal(error);
    } finally {
      if (current === opening) pending = null;
    }
    await tick();
    if (current !== opening) return false;
    dialog.querySelector<HTMLElement>("[data-retirement-cancel]")?.focus();
    return true;
  }

  function refusal(error: unknown): string {
    if (error instanceof PlannerFetchError && error.isPlannerError) return error.message;
    return "Regular Staff lost the connection. Check the Manager before you try again.";
  }

  async function submit(): Promise<void> {
    const opening = current;
    if (!opening || !facts || pending !== null) return;
    const path = `/api/managers/${encodeURIComponent(opening.id)}`;
    const options = { transport: "http" as const };
    message = null;
    pending = removesTickets ? (facts.open ? (total === 1 ? "Stopping and deleting task…" : "Stopping and deleting tasks…") : (total === 1 ? "Deleting task…" : "Deleting tasks…")) : "Deleting Manager…";
    try {
      const query = new URLSearchParams(removesTickets ? { delete_tickets: "true", confirmation: facts.confirmation } : { tickets_to: holder });
      const result = await mutateJson<{ deleted_ticket_ids: string[] }>(`${path}?${query}`, { ...options, method: "DELETE" });
      if (current !== opening) return;
      for (const id of result.deleted_ticket_ids) leaveDeletedTicket(id, null);
      leaveDeletedManager(opening.id);
      void closeDialog(dialog, { away: POP_AWAY });
    } catch (error) {
      if (current !== opening) return;
      const refused = refusal(error);
      // The numbers can be old, and a lost answer can hide a finished delete.
      const found = await read(opening);
      if (current !== opening) return;
      if (found) message = refused;
      else {
        leaveDeletedManager(opening.id);
        void closeDialog(dialog, { away: POP_AWAY });
      }
    }
  }
</script>

{#snippet destination(label: string)}
  <span class="holder">
    <select aria-label={label} bind:value={holder} disabled={pending !== null} onchange={() => fate = "move"}>
      <option value="chief">{CHIEF_LABEL}</option>
      {#each facts?.others ?? [] as item (item.id)}<option value={item.id}>{linkLabels(item.title)}</option>{/each}
    </select>
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
  </span>
{/snippet}

<dialog bind:this={dialog} {@attach closesWithBack} aria-labelledby={heading} aria-describedby={facts ? heading + "-detail" : undefined}
  oncancel={event => { event.preventDefault(); cancel(); }} data-manager-deletion>
  {#if facts}
    <form onsubmit={event => { event.preventDefault(); void submit(); }}>
      <h2 id={heading}>Delete “{linkLabels(facts.title)}”?</h2>
      <div id={heading + "-detail"}>
        <p>This permanently deletes the Manager, its schedules, its page and its files. You can no longer open its chat.</p>
        {#if total}
          <p>{ticketFacts}</p>
          <div class="choice">
            <label><input type="radio" name={heading + "-fate"} value="move" bind:group={fate} disabled={pending !== null} />Move {total === 1 ? "it" : "them"} to</label>
            {@render destination("Who takes the tasks")}
          </div>
          {#if fate === "move" && facts.open}<p class="note nested">Unfinished tasks keep going.</p>{/if}
          <div class="choice">
            <label><input type="radio" name={heading + "-fate"} value="delete" bind:group={fate} disabled={pending !== null} />Delete {total === 1 ? "it" : "them"} too</label>
          </div>
          {#if removesTickets}<p class="warning nested">{managerDeleteWarning(facts.open, facts.done)}</p>{/if}
          {#if removesTickets && blockedNames}<p class="warning">This removes a block on {blockedNames}. Work can start if all other checks pass.</p>{/if}
        {/if}
      </div>
      {#if message}<p class="failure" role="alert">{linkLabels(message)}</p>{/if}
      <footer>
        {#if pending}<span class="pending" role="status">{pending}</span>{/if}
        <Button variant="ghost" disabled={pending !== null} onclick={cancel} data-retirement-cancel>Cancel</Button>
        <Button type="submit" class="delete-manager" disabled={pending !== null}>
          {removesTickets ? `Delete Manager and ${tickets(total)}` : "Delete"}
        </Button>
      </footer>
    </form>
  {:else}
    <h2 id={heading} role={message ? undefined : "status"}>{message ? "Manager not available" : pending ?? "The Manager no longer exists."}</h2>
    {#if message}<p>{message}</p>{/if}
    <footer><Button variant="ghost" onclick={cancel}>Close</Button></footer>
  {/if}
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; overflow-wrap:anywhere; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .choice { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); min-height:var(--button-height); margin-top:var(--space-3); }
  .choice label { display:flex; align-items:center; gap:var(--space-2); cursor:pointer; }
  .choice input { margin:0; accent-color:var(--tone-strong); }
  .holder { position:relative; display:inline-flex; align-items:center; min-width:0; max-width:100%; }
  .holder select { appearance:none; max-width:100%; height:var(--button-height); padding:0 calc(var(--space-5) + var(--space-2)) 0 var(--space-3); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-md); background:transparent; color:var(--tone-primary); font:inherit; text-overflow:ellipsis; cursor:pointer; }
  .holder select:focus-visible { outline:var(--focus-width) solid var(--focus-ring); }
  .holder svg { position:absolute; right:var(--space-2); width:14px; height:14px; color:var(--tone-tertiary); pointer-events:none; }
  .note, .nested { margin-top:var(--space-1); font-size:var(--type-small); }
  .note { color:var(--tone-tertiary); }
  .nested { padding-left:calc(13px + var(--space-2)); }
  .warning { color:var(--accent-attention); }
  .failure { color:var(--accent-error); }
  footer { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
  .pending { margin-right:auto; color:var(--tone-tertiary); font-size:var(--type-small); }
  footer :global(.button.delete-manager) { color:var(--accent-error); background-color:var(--error-surface); }
</style>
