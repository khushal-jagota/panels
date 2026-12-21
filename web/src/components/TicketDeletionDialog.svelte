<script module lang="ts">
  import { createContext } from "svelte";
  // A list refresh can unmount either menu before the delete response arrives.
  export const [ticketDeletion, provideTicketDeletion] =
    createContext<(id: string, managerId: string | null) => void>();
</script>

<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import type { TicketDeletion, TicketDeletionPreview } from "../../../server/tickets/contracts";
  import { fetchJson, PlannerFetchError } from "../lib/api";
  import { mutateJson } from "../lib/mutate";
  import { WORKER_CLEANUP_RECHECK_LIMIT_MS } from "../lib/requestLimit/config";
  import { leaveDeletedTicket } from "../lib/settings/returnPlace";
  import { openDialog, closeDialog, POP_AWAY } from "../lib/motion/presence";
  import Button from "./Button.svelte";

  type State =
    | { kind: "pending"; label: string }
    | { kind: "confirm"; preview: TicketDeletionPreview; changed: boolean }
    | { kind: "error"; message: string }
    | { kind: "unknown" };

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let view = $state.raw<State>({ kind: "pending", label: "" });
  let ticketId: string;
  let managerId: string | null;
  let notice = $state("");
  const receiptDurationMs = 3000;
  let timer: ReturnType<typeof setTimeout>;
  onDestroy(() => clearTimeout(timer));

  const path = () => `/api/tickets/${encodeURIComponent(ticketId)}`;
  const absent = (error: unknown) => error instanceof PlannerFetchError &&
    error.code === "not_found" && (error.detail as {ticket_id?: string})?.ticket_id === ticketId;

  export function open(id: string, manager: string | null): void {
    if (dialog.open) return;
    ticketId = id;
    managerId = manager;
    notice = "";
    openDialog(dialog, { away: POP_AWAY });
    void read("initial");
  }

  function cancel(): void {
    if (view.kind !== "pending") void closeDialog(dialog, { away: POP_AWAY });
  }

  function finish(already = false): void {
    void closeDialog(dialog, { away: POP_AWAY });
    leaveDeletedTicket(ticketId, managerId);
    notice = already ? "Ticket already deleted" : "Ticket deleted";
    clearTimeout(timer);
    timer = setTimeout(() => { notice = ""; }, receiptDurationMs);
  }

  async function present(next: State): Promise<void> {
    view = next;
    await tick();
    dialog.querySelector("button")?.focus();
  }

  const offline = "You are offline. Reconnect to delete this Ticket. Personnel did not send a request.";
  function refusal(error: unknown): string {
    if (error instanceof PlannerFetchError && error.isPlannerError) return error.message;
    return "Personnel cannot reach the server. Check your connection and try again.";
  }

  async function read(reason: "initial" | "changed" | "check"): Promise<void> {
    view = { kind: "pending", label: "Checking Ticket…" };
    try {
      if (!navigator.onLine) return present(reason === "check" ? { kind: "unknown" } : { kind: "error", message: offline });
      const preview = await fetchJson<TicketDeletionPreview>(path() + "/deletion", {
        cache: "no-store", transport: "http"
      });
      managerId = preview.manager_id;
      if (reason === "check") {
        await present({ kind: "error", message: "The Ticket still exists. No second request was sent." });
      } else {
        await present({ kind: "confirm", preview, changed: reason === "changed" });
      }
    } catch (error) {
      if (absent(error)) return finish(reason !== "check");
      if (reason === "check") return present({ kind: "unknown" });
      await present({ kind: "error", message: refusal(error) });
    }
  }

  async function remove(): Promise<void> {
    if (view.kind !== "confirm") return;
    if (!navigator.onLine) return present({ kind: "error", message: offline });
    const { stop_required, confirmation } = view.preview;
    view = { kind: "pending", label: stop_required ? "Stopping Worker and deleting Ticket…" : "Deleting Ticket…" };
    const query = new URLSearchParams({ confirmation });
    if (stop_required) query.set("force", "true");
    try {
      const result = await mutateJson<TicketDeletion & { ok: true }>(path() + "?" + query, {
        method: "DELETE", transport: "http", limitMs: WORKER_CLEANUP_RECHECK_LIMIT_MS
      });
      if (result.ok && result.ticket_id === ticketId) return finish();
    } catch (error) {
      if (absent(error)) return finish(true);
      if (error instanceof PlannerFetchError && error.isPlannerError) {
        if (error.code === "already_running" || error.code === "revision_conflict") return read("changed");
        return present({ kind: "error", message: refusal(error) });
      }
    }
    // A lost response might hide a committed delete. Only a read can follow it.
    await read("check");
  }
</script>

<dialog bind:this={dialog} aria-labelledby={heading} aria-describedby={view.kind === "pending" ? undefined : heading + "-detail"}
  oncancel={event => { event.preventDefault(); cancel(); }} data-ticket-deletion>
  {#if view.kind === "pending"}
    <h2 id={heading} role="status">{view.label}</h2>
  {:else}
    <h2 id={heading}>{view.kind === "confirm" ? `Delete “${view.preview.title}”?` :
      view.kind === "unknown" ? "Deletion status unknown" : "Ticket not deleted"}</h2>
    <div id={heading + "-detail"}>
      {#if view.kind === "confirm"}
        {@const preview = view.preview}
        {#if view.changed}<p class="warning">The Ticket changed. Check the details again.</p>{/if}
        <p>{preview.stop_required ? "Personnel will stop the Worker first. " : ""}This permanently deletes the Ticket, its artifacts and any work you did not push. You cannot undo this.</p>
        {#if preview.blocks.length}
          <p class="warning">This removes a block on {preview.blocks.map(block => `“${block.title}”`).join(", ")}. Work can start if all other checks pass.</p>
        {/if}
      {:else if view.kind === "unknown"}
        <p>Personnel lost the connection before it could check the result. Check again when you reconnect.</p>
      {:else}
        <p>{view.message}</p>
      {/if}
    </div>
    <footer>
      <Button variant="ghost" onclick={cancel}>{view.kind === "error" ? "Close" : "Cancel"}</Button>
      {#if view.kind === "confirm"}
        <Button class="delete-ticket" onclick={remove}>{view.preview.stop_required ? "Stop and delete" : "Delete"}</Button>
      {:else if view.kind === "unknown"}
        <Button variant="primary" onclick={() => read("check")}>Check again</Button>
      {/if}
    </footer>
  {/if}
</dialog>
{#if notice}<div class="receipt" role="status">{notice}</div>{/if}

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; overflow-wrap:anywhere; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .warning { color:var(--accent-attention); }
  footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
  footer :global(.button.delete-ticket) { color:var(--accent-error); background-color:var(--error-surface); }
  .receipt { position:fixed; z-index:var(--media-viewer-layer); top:var(--space-5); left:50%; transform:translateX(-50%); pointer-events:none; width:max-content; background:var(--surface-raised); color:var(--tone-strong); padding:var(--space-3) var(--space-4); box-shadow:var(--shadow-float); border-radius:var(--radius-lg); font-size:var(--type-row); }
</style>
