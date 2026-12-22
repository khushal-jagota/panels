<script module lang="ts">
  import { createContext } from "svelte";
  export type ManagerRetirement = "archive" | "delete";
  // The menu that asks can unmount before the answer arrives, so the Stage holds the dialog.
  export const [managerRetirement, provideManagerRetirement] =
    createContext<(action: ManagerRetirement, id: string) => void>();
</script>

<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { tick } from "svelte";
  import type { ManagerDeletionPreview } from "../../../server/managers/contracts";
  import { fetchJson, PlannerFetchError } from "../lib/api";
  import { mutateJson } from "../lib/mutate";
  import { MANAGER_RETIREMENT_LIMIT_MS } from "../lib/requestLimit/config";
  import { leaveDeletedManager, leaveDeletedTicket } from "../lib/settings/returnPlace";
  import { openDialog, closeDialog, POP_AWAY } from "../lib/motion/presence";
  import type { ManagersResponse, ManagerSummary } from "../lib/types";
  import Button from "./Button.svelte";

  type Facts = { title: string; archived: boolean; open: number; done: number; others: ManagerSummary[]; blocks: ManagerDeletionPreview["blocks"]; confirmation: string | null };

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let action = $state<ManagerRetirement>("archive");
  let managerId = "";
  let facts = $state.raw<Facts | null>(null);
  let pending = $state<string | null>(null);
  let message = $state<string | null>(null);
  let fate = $state<"move" | "delete">("move");
  let holder = $state("chief");

  const total = $derived(facts ? facts.open + facts.done : 0);
  const removesTickets = $derived(action === "delete" && fate === "delete" && total > 0);
  const tickets = (count: number, kind = "") => `${count} ${kind ? kind + " " : ""}${count === 1 ? "Ticket" : "Tickets"}`;
  const ticketFacts = $derived(!facts ? "" : facts.open && facts.done ? `It has ${facts.open} open and ${facts.done} done Tickets.`
    : facts.open ? `It has ${tickets(facts.open, "open")}.` : `It has ${tickets(facts.done, "done")}.`);

  const NAMED_BLOCKS = 3;
  const blockedNames = $derived.by(() => {
    const blocks = facts?.blocks ?? [];
    const rest = blocks.length - NAMED_BLOCKS;
    return blocks.slice(0, NAMED_BLOCKS).map(block => `“${linkLabels(block.title)}”`).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
  });

  export function open(next: ManagerRetirement, id: string): void {
    if (dialog.open) return;
    action = next;
    managerId = id;
    fate = "move";
    holder = "chief";
    message = null;
    facts = null;
    pending = "Checking Manager…";
    openDialog(dialog, { away: POP_AWAY });
    void read();
  }

  function cancel(): void {
    if (pending === null || facts === null) void closeDialog(dialog, { away: POP_AWAY });
  }

  /** The Manager and who can take its Tickets. False when the Manager no longer exists. */
  async function read(): Promise<boolean> {
    try {
      const [own, all, deletion] = await Promise.all([
        fetchJson<ManagerSummary & { ticket_needs: Record<string, number> }>(
          `/api/managers?detail=full&id=${encodeURIComponent(managerId)}`, { cache: "no-store", transport: "http" }),
        fetchJson<ManagersResponse>("/api/managers?detail=full", { cache: "no-store", transport: "http" }),
        action === "delete" ? fetchJson<ManagerDeletionPreview>(
          `/api/managers/${encodeURIComponent(managerId)}/deletion`, { cache: "no-store", transport: "http", limitMs: MANAGER_RETIREMENT_LIMIT_MS }) : null
      ]);
      const allTickets = Object.values(own.ticket_needs).reduce((sum, value) => sum + value, 0);
      const ownDone = own.ticket_needs.done ?? 0;
      // A delete shows only what its confirmation covers, all from one read.
      const { title, open, done } = deletion ?? { title: own.title, open: allTickets - ownDone, done: ownDone };
      const others = all.managers.filter(item => item.id !== managerId && !item.settled);
      if (holder !== "chief" && !others.some(item => item.id === holder)) holder = "chief";
      facts = { title, archived: own.archived_at != null, open, done, others, blocks: deletion?.blocks ?? [], confirmation: deletion?.confirmation ?? null };
    } catch (error) {
      if (error instanceof PlannerFetchError && error.code === "not_found") return false;
      message = refusal(error);
    } finally {
      pending = null;
    }
    await tick();
    dialog.querySelector<HTMLElement>("[data-retirement-cancel]")?.focus();
    return true;
  }

  function refusal(error: unknown): string {
    if (error instanceof PlannerFetchError && error.isPlannerError) return error.message;
    return "Regular Staff lost the connection. Check the Manager before you try again.";
  }

  async function submit(): Promise<void> {
    if (!facts || pending !== null) return;
    const path = `/api/managers/${encodeURIComponent(managerId)}`;
    const options = { transport: "http" as const, limitMs: MANAGER_RETIREMENT_LIMIT_MS };
    message = null;
    pending = action === "archive" ? "Stopping Manager…" : removesTickets ? "Stopping Workers and deleting…" : "Deleting Manager…";
    try {
      if (action === "archive") {
        await mutateJson(path + "/archive", { ...options, method: "POST", body: { tickets_to: holder } });
      } else {
        const query = new URLSearchParams(removesTickets ? { delete_tickets: "true", confirmation: facts.confirmation! } : { tickets_to: holder });
        const result = await mutateJson<{ deleted_ticket_ids: string[] }>(`${path}?${query}`, { ...options, method: "DELETE" });
        for (const id of result.deleted_ticket_ids) leaveDeletedTicket(id, null);
        leaveDeletedManager(managerId);
      }
      void closeDialog(dialog, { away: POP_AWAY });
    } catch (error) {
      const refused = refusal(error);
      // The numbers can be old, and a lost answer can hide a finished archive or delete.
      const exists = await read();
      if (exists && !(action === "archive" && facts?.archived)) message = refused;
      else {
        if (!exists) leaveDeletedManager(managerId);
        void closeDialog(dialog, { away: POP_AWAY });
      }
    }
  }
</script>

{#snippet destination(label: string)}
  <span class="holder">
    <select aria-label={label} bind:value={holder} disabled={pending !== null} onchange={() => fate = "move"}>
      <option value="chief">The Boss</option>
      {#each facts?.others ?? [] as item (item.id)}<option value={item.id}>{linkLabels(item.title)}</option>{/each}
    </select>
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
  </span>
{/snippet}

<dialog bind:this={dialog} aria-labelledby={heading} aria-describedby={facts ? heading + "-detail" : undefined}
  oncancel={event => { event.preventDefault(); cancel(); }} data-manager-retirement={action}>
  {#if facts}
    <form onsubmit={event => { event.preventDefault(); void submit(); }}>
      <h2 id={heading}>{action === "archive" ? "Archive" : "Delete"} “{linkLabels(facts.title)}”?</h2>
      <div id={heading + "-detail"}>
        {#if action === "archive"}
          <p>It stops and leaves the sidebar. Its chat, page{facts.done ? "," : " and"} files{facts.done ? ` and ${tickets(facts.done, "done")}` : ""} stay. You can restore it from Settings.</p>
          {#if facts.open}
            <div class="choice"><span>Move {tickets(facts.open, "open")} to</span>{@render destination("Who takes the open Tickets")}</div>
            <p class="note">{facts.open === 1 ? "Its Worker keeps" : "Their Workers keep"} going.</p>
          {/if}
        {:else}
          <p>This permanently deletes the Manager, its schedules, its page and its files. You can no longer open its chat.</p>
          {#if total}
            <p>{ticketFacts}</p>
            <div class="choice">
              <label><input type="radio" name={heading + "-fate"} value="move" bind:group={fate} disabled={pending !== null} />Move {total === 1 ? "it" : "them"} to</label>
              {@render destination("Who takes the Tickets")}
            </div>
            {#if fate === "move" && facts.open}<p class="note nested">Workers on open Tickets keep going.</p>{/if}
            <div class="choice">
              <label><input type="radio" name={heading + "-fate"} value="delete" bind:group={fate} disabled={pending !== null} />Delete {total === 1 ? "it" : "them"} too</label>
            </div>
            {#if removesTickets}<p class="warning nested">{facts.open ? "This stops their Workers. " : ""}The Tickets, their files and any unpushed work are gone for good.</p>{/if}
            {#if removesTickets && blockedNames}<p class="warning">This removes a block on {blockedNames}. Work can start if all other checks pass.</p>{/if}
          {/if}
        {/if}
      </div>
      {#if message}<p class="failure" role="alert">{linkLabels(message)}</p>{/if}
      <footer>
        {#if pending}<span class="pending" role="status">{pending}</span>{/if}
        <Button variant="ghost" disabled={pending !== null} onclick={cancel} data-retirement-cancel>Cancel</Button>
        <Button type="submit" variant={action === "archive" ? "primary" : undefined} class={action === "delete" ? "delete-manager" : undefined} disabled={pending !== null}>
          {action === "archive" ? "Archive" : removesTickets ? `Delete Manager and ${tickets(total)}` : "Delete"}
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
