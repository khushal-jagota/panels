<script lang="ts" module>
  import type { SlackState } from "../../../../server/boss_chat/slack/contracts";
  import type { TelegramState } from "../../../../server/boss_chat/telegram/contracts";

  export type PlaceState = SlackState | TelegramState;
  export interface KeyField { label: string; placeholder: string }
</script>

<script lang="ts" generics="State extends PlaceState, Field extends string">
  import { useQueryClient, type CreateQueryResult } from "@tanstack/svelte-query";
  import { untrack, type Snippet } from "svelte";
  import { kept } from "../../lib/keptPage.svelte";
  import { PlannerFetchError } from "../../lib/api";
  import { messageTimeLabel } from "../../lib/conversation/transcript";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import DangerButton from "./DangerButton.svelte";
  import ExpandingRow from "./ExpandingRow.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";
  import SecretInput from "./SecretInput.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  /* One place where the User talks with The Boss: connects it with keys and a code, and shows how the connection is. */
  let { service, name, query, queryKey, fields, connect, disconnect, connectedTo, waitsFor, again, steps, code, connected }: {
    /** The mark of the service, also the end of the row's address. */
    service: string;
    name: string;
    query: CreateQueryResult<State>;
    queryKey: readonly unknown[];
    fields: Record<Field, KeyField>;
    connect: (keys: Record<Field, string>) => Promise<State>;
    disconnect: () => Promise<State>;
    connectedTo: string;
    /** What the closed row says while it waits for the code. */
    waitsFor: string;
    /** Why the User must connect again. */
    again: string;
    /** Puts each key field into a list of steps. */
    steps: Snippet<[Snippet<[Field]>]>;
    /** What the User does with the code, and the button for it. */
    code: { text: Snippet; open: Snippet };
    connected: Snippet;
  } = $props();
  const client = useQueryClient();
  const place = $derived(query.data);
  const names = $derived(Object.keys(fields) as Field[]);
  const expansion = kept(`row:boss-in-${untrack(() => service)}`, false);
  let keys = $state<Partial<Record<Field, string>>>({});
  let busy = $state<"connect" | "disconnect" | null>(null);
  let error = $state<{ text: string; field: unknown } | null>(null);
  const ready = $derived(names.every(field => keys[field]?.trim()));
  const formShown = $derived(place?.state === "not_connected" || place?.state === "connect_again");
  const row = $derived({
    not_connected: "Connect", waiting_for_code: waitsFor, connected: `Connected to ${connectedTo}`, no_connection: "No connection", connect_again: "Connect again",
  });
  const time = (seconds: number): string => messageTimeLabel(seconds)?.short ?? "";

  // What the User must do or know stands open.
  $effect(() => { if (place && place.state !== "not_connected" && place.state !== "connected") expansion.value = true; });

  async function change(kind: "connect" | "disconnect", request: () => Promise<State>): Promise<void> {
    if (busy) return;
    busy = kind;
    error = null;
    try {
      const next = await request();
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, next);
      keys = {};
    } catch (problem) {
      const detail = problem instanceof PlannerFetchError ? (problem.detail as { field?: unknown } | null | undefined) : null;
      error = { text: errorMessage(problem), field: detail?.field };
    } finally { busy = null; }
  }
  const submit = () => { if (ready) void change("connect", () => connect({ ...keys } as Record<Field, string>)); };
  const end = () => void change("disconnect", disconnect);
  const atField = $derived(names.some(field => field === error?.field));
</script>

{#snippet key(field: Field)}
  <SecretInput bind:value={() => keys[field] ?? "", value => { keys[field] = value; }} label={fields[field].label} placeholder={fields[field].placeholder} disabled={busy !== null} onenter={submit} />
  {#if error?.field === field}<p class="error" role="alert">{error.text}</p>{/if}
{/snippet}
{#snippet form()}
  <form autocomplete="off" onsubmit={event => { event.preventDefault(); submit(); }}>
    {@render steps(key)}
    {#if error && !atField}<p class="error" role="alert">{error.text}</p>{/if}
    <div class="foot">
      <button type="submit" class="button button--primary" disabled={busy !== null || !ready}>{busy === "connect" ? "Checking…" : "Continue"}</button>
      {#if place?.state === "connect_again"}{@render ending()}{/if}
    </div>
  </form>
{/snippet}
{#snippet ending()}
  <DangerButton label="Disconnect" question="Disconnect {name}?" busy={busy === "disconnect" ? "Disconnecting…" : null} onconfirm={end} />
{/snippet}

{#if place}
  <ExpandingRow rowId="boss-in-{service}" name="The Boss in {name}" {expansion} meta={row[place.state]}>
    {#snippet icon()}<ServiceIcon {service} {name} />{/snippet}
    <div class="place">
      {#if place.state === "not_connected"}
        {#if "problem" in place && place.problem}<p class="error" role="alert">{again}</p>
        {:else}<p>Write to The Boss from {name} and get the answer there.</p>{/if}
        {@render form()}
      {:else if place.state === "waiting_for_code"}
        {@render code.text()}
        <p class="waiting" role="status"><span class="spin" aria-hidden="true"></span>Waits for your message. The code works until {time(place.ends_at)}.</p>
        <div class="foot">
          {@render code.open()}
          <Button variant="ghost" disabled={busy !== null} onclick={end}>Cancel</Button>
        </div>
      {:else if place.state === "connect_again"}
        <p class="error" role="alert">{again} Connect again.</p>
        {@render form()}
      {:else}
        {#if place.state === "no_connection"}<p role="status">No connection to {name} since {time(place.since)}. It tries again by itself.</p>
        {:else}{@render connected()}{/if}
        <div class="foot"><span></span>{@render ending()}</div>
      {/if}
      {#if error && !formShown}<p class="error" role="alert">{error.text}</p>{/if}
    </div>
  </ExpandingRow>
{:else if query.isError}
  <div class="note" role="alert"><span>Could not load {name}.</span><Button disabled={query.isFetching} onclick={() => void query.refetch()}>Try again</Button></div>
{:else}
  <RowSkeletons rows={1} icon label="Loading {name}…" />
{/if}

<style>
  /* The steps and the texts come from the place, so these rules reach into them. */
  .place, form { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); }
  .place :global(p) { margin:0; font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); }
  .place :global(ol) { display:grid; gap:var(--space-4); margin:0; padding:0 0 0 20px; font-size:var(--type-row); color:var(--tone-tertiary); }
  .place :global(li) { padding-left:var(--space-1); }
  .place :global(li p) { margin-bottom:var(--space-2); }
  .place :global(li .error) { margin:var(--space-2) 0 0; }
  .place :global(li > .secret) { width:100%; background:var(--surface-recessed); }
  .place :global(.small) { font-size:var(--type-small); color:var(--tone-tertiary); }
  .place :global(.error) { color:var(--accent-error); }
  .foot { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); }
  .waiting { display:flex; align-items:center; gap:var(--space-2); }
  .spin { flex:none; width:14px; height:14px; border:2px solid var(--border-raised); border-top-color:currentColor; border-radius:50%; animation:panels-spin var(--motion-loop-spin) linear infinite; }
  .note { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); min-height:42px; padding:0 var(--space-4); font-size:var(--type-row); color:var(--tone-tertiary); }
  @media (prefers-reduced-motion:reduce) { .spin { animation:none; } }
</style>
