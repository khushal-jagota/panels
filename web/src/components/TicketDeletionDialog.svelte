<script module lang="ts">
  import { visit } from "../lib/pageMove/visit";
  import { createContext } from "svelte";
  // A list refresh can unmount either menu before the delete response arrives.
  export const [ticketDeletion, provideTicketDeletion] =
    createContext<(id: string, managerId: string | null) => void>();
</script>

<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { askToPush } from "../lib/cloud/requests";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import { onDestroy, tick } from "svelte";
  import type { TicketDeletion, TicketDeletionPreview } from "../../../server/tickets/contracts";
  import { fetchJson, PlannerFetchError } from "../lib/api";
  import { mutateJson } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { TICKET_DELETION_READ_LIMIT_MS, WORKER_CLEANUP_RECHECK_LIMIT_MS } from "../lib/requestLimit/config";
  import { takeFromReview } from "../lib/review/ownActs";
  import { leaveDeletedTicket } from "../lib/pageMove/returnPlace";
  import { openDialog, closeDialog, POP_AWAY } from "../lib/motion/presence";
  import { closesWithBack } from "../lib/pageMove/travel.svelte";
  import Button from "./Button.svelte";
  import KeptWorkList from "./settings/KeptWorkList.svelte";

  type State =
    | { kind: "pending"; label: string }
    | { kind: "confirm"; preview: TicketDeletionPreview; changed: boolean }
    | { kind: "error"; message: string }
    | { kind: "unknown" };

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let view = $state.raw<State>({ kind: "pending", label: "" });
  // What a screen reader hears while the confirmation stays up and its button spins.
  let deleting = $state("");
  let pushing = $state.raw<{ id: string; manager: string | null } | null>(null);
  onDestroy(() => { pushing = null; });
  let ticketId: string;
  let managerId: string | null;

  const path = () => `/api/tickets/${encodeURIComponent(ticketId)}`;
  const absent = (error: unknown) => error instanceof PlannerFetchError &&
    error.code === "not_found" && (error.detail as {ticket_id?: string})?.ticket_id === ticketId;

  export function open(id: string, manager: string | null): void {
    if (dialog.open) return;
    ticketId = id;
    pushing = null;
    managerId = manager;
    deleting = "";
    openDialog(dialog, { away: POP_AWAY });
    void read("initial");
  }

  function cancel(): void {
    if (view.kind === "pending" || deleting) return;
    pushing = null;
    void closeDialog(dialog, { away: POP_AWAY });
  }

  function finish(): void {
    void closeDialog(dialog, { away: POP_AWAY });
    leaveDeletedTicket(ticketId, managerId);
  }

  async function present(next: State): Promise<void> {
    view = next;
    deleting = "";
    await tick();
    dialog.querySelector("button")?.focus();
  }

  const offline = "Offline. Reconnect to delete this task. Regular Staff did not send a request.";
  function refusal(error: unknown): string {
    if (error instanceof PlannerFetchError && error.isPlannerError) return error.message;
    return "Regular Staff cannot reach the server. Check the connection and try again.";
  }

  async function read(reason: "initial" | "changed" | "check"): Promise<void> {
    if (!deleting) view = { kind: "pending", label: "Checking task…" };
    try {
      if (!navigator.onLine) return present(reason === "check" ? { kind: "unknown" } : { kind: "error", message: offline });
      const preview = await fetchJson<TicketDeletionPreview>(path() + "/deletion", {
        cache: "no-store", transport: "http", limitMs: TICKET_DELETION_READ_LIMIT_MS
      });
      managerId = preview.manager_id;
      if (reason === "check") {
        await present({ kind: "error", message: "The task still exists. No second request was sent." });
      } else {
        await present({ kind: "confirm", preview, changed: reason === "changed" });
      }
    } catch (error) {
      if (absent(error)) return finish();
      if (reason === "check") return present({ kind: "unknown" });
      await present({ kind: "error", message: refusal(error) });
    }
  }

  /** The person deletes the task again after the push. The chat of the task opens and shows the message. */
  async function push(): Promise<void> {
    if (pushing || deleting) return;
    // A canceled push can finish after this same task opens again.
    const request = { id: ticketId, manager: managerId };
    pushing = request;
    try {
      const { body } = await queryClient.fetchQuery(queries.workspaceTicket(request.id));
      if (pushing !== request) return;
      const sent = await askToPush({ kind: "ticket", id: request.id }, "conversation_id" in body ? body.conversation_id : null);
      if (pushing !== request) return;
      void closeDialog(dialog, { away: POP_AWAY });
      visit(workspaceAddress({ kind: "ticket", id: request.id, ...(request.manager ? { openedFromManagerId: request.manager } : {}) }, null, sent.conversation_id));
    } catch (error) {
      if (pushing === request) await present({ kind: "error", message: refusal(error) });
    } finally {
      if (pushing === request) pushing = null;
    }
  }

  async function remove(): Promise<void> {
    if (view.kind !== "confirm" || pushing || deleting) return;
    if (!navigator.onLine) return present({ kind: "error", message: offline });
    const { stop_required, confirmation } = view.preview;
    deleting = stop_required ? "Stopping and deleting task…" : "Deleting task…";
    const query = new URLSearchParams({ confirmation });
    try {
      const result = await takeFromReview(`ticket:${ticketId}`, () => mutateJson<TicketDeletion & { ok: true }>(path() + "?" + query, {
        method: "DELETE", transport: "http", limitMs: WORKER_CLEANUP_RECHECK_LIMIT_MS
      }));
      if (result.ok && result.ticket_id === ticketId) return finish();
    } catch (error) {
      if (absent(error)) return finish();
      if (error instanceof PlannerFetchError && error.isPlannerError) {
        if (error.code === "already_running" || error.code === "revision_conflict") return read("changed");
        return present({ kind: "error", message: refusal(error) });
      }
    }
    // A lost delete response might hide a committed delete, so only a read may follow it.
    await read("check");
  }
</script>

<dialog bind:this={dialog} {@attach closesWithBack} aria-labelledby={heading} aria-describedby={view.kind === "pending" ? undefined : heading + "-detail"}
  oncancel={event => { event.preventDefault(); cancel(); }} data-ticket-deletion>
  {#if view.kind === "pending"}
    <h2 id={heading} role="status">{view.label}</h2>
  {:else}
    <h2 id={heading}>{view.kind === "confirm" ? `Delete “${linkLabels(view.preview.title)}”?` :
      view.kind === "unknown" ? "Deletion status unknown" : "Task not deleted"}</h2>
    <div id={heading + "-detail"}>
      {#if view.kind === "confirm"}
        {@const preview = view.preview}
        {#if view.changed}<p class="warning">The task changed. Check the details again.</p>{/if}
        <p>{preview.stop_required ? "Regular Staff will stop the task first. " : ""}This deletes the task, its files and {preview.cloud ? "its cloud computer" : "any unpushed work"}. You can’t undo this.</p>
        {#if preview.cloud?.count}
          <p>This work is only on the cloud computer:</p>
          <div class="kept"><KeptWorkList kept={preview.cloud.kept} count={preview.cloud.count} /></div>
        {/if}
        {#if preview.blocks.length}
          <p class="warning">This removes a block on {preview.blocks.map(block => `“${linkLabels(block.title)}”`).join(", ")}. Work can start if all other checks pass.</p>
        {/if}
      {:else if view.kind === "unknown"}
        <p>Regular Staff lost the connection before it could check the result. Check again after reconnection.</p>
      {:else}
        <p>{view.message}</p>
      {/if}
    </div>
    <footer class:pushing={!!pushing}>
      <Button variant="ghost" disabled={!!deleting} onclick={cancel}>{view.kind === "error" ? "Close" : "Cancel"}</Button>
      {#if view.kind === "confirm"}
        {#if view.preview.cloud?.count}<Button disabled={!!pushing || !!deleting} onclick={() => void push()}>Push it first</Button>{/if}
        <!-- Not `disabled`: the button keeps the focus while it spins. -->
        <Button class="delete-ticket" aria-disabled={!!pushing || !!deleting} onclick={remove}>
          <span class:hidden={deleting}>{view.preview.cloud ? (view.preview.cloud.count ? "Delete with the work" : "Delete") : view.preview.stop_required ? "Stop and delete" : "Delete"}</span>
          {#if deleting}<span class="spinner" aria-hidden="true"></span>{/if}
        </Button>
      {:else if view.kind === "unknown"}
        <Button variant="primary" onclick={() => read("check")}>Check again</Button>
      {/if}
    </footer>
    <span class="sr-only" role="status">{deleting}</span>
  {/if}
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); max-height:calc(100% - var(--space-5)); margin:auto; overflow:auto; overflow-wrap:anywhere; padding:var(--space-5); border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); box-shadow:var(--shadow-float); font-size:var(--type-row); }
  dialog::backdrop { background:var(--scrim); }
  h2 { font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); margin:0; }
  p { color:var(--tone-secondary); margin:var(--space-3) 0 0; }
  .kept { margin-top:var(--space-3); }
  .warning { color:var(--accent-attention); }
  footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-5); }
  footer :global(.button.delete-ticket) { color:var(--accent-error); background-color:var(--error-surface); }
  footer :global(.button.delete-ticket) { position:relative; }
  footer :global(.button.delete-ticket[aria-disabled="true"]) { cursor:default; }
  footer.pushing :global(.button.delete-ticket) { color:var(--tone-faint); background-color:var(--button-secondary-fill); }
  .hidden { visibility:hidden; }
  .sr-only { position:absolute; width:1px; height:1px; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; }
  .spinner { position:absolute; inset:0; margin:auto; width:12px; height:12px; box-sizing:border-box; border:1.5px solid currentColor; border-right-color:transparent; border-radius:var(--radius-pill); animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (prefers-reduced-motion: reduce) { .spinner { animation:none; } }
</style>
