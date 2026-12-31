<script lang="ts">
  /** A finished month on the whole screen, over the app. */
  import { onDestroy } from "svelte";
  import type { WrappedPage, WrappedView } from "../../../server/wrapped/contracts";
  import { fetchJson } from "../lib/api";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { openMonth, openWrapped } from "../lib/wrapped/month.svelte";
  import { INVITE, PICTURES } from "../lib/wrapped/pictures";
  import type { Player } from "../lib/wrapped/player";
  import Button from "./Button.svelte";
  import { repeatOnReturn } from "../lib/repeatedReads";
  import ErrorLine from "./ErrorLine.svelte";

  let { month }: { month: string } = $props();
  let failure = $state.raw<unknown>(null);
  let player: Player | null = null;
  let closed = false;
  const close = () => { closed = true; openMonth.month = null; };

  async function older(): Promise<{ month: string; name: string; open: () => void } | undefined> {
    const view = await queryClient.fetchQuery({ ...queries.wrapped(), staleTime: Infinity }) as unknown as { body: WrappedView };
    const before = view.body.months.find((one) => one.type !== null && one.month < month);
    return before && { month: before.month, name: before.name, open: () => openWrapped(before.month) };
  }
  function play(dialog: HTMLDialogElement): void {
    dialog.showModal();
    const start = async () => {
      failure = null;
      try {
        const [{ playWrapped }, page, before] = await Promise.all([
          import("../lib/wrapped/player"), fetchJson<WrappedPage>(`/api/wrapped/${month}`), older().catch(() => undefined),
        ]);
        if (closed) return;
        const { seed, character, ...story } = page;
        player = await playWrapped(dialog, { ...story, casting: { seed, own: page.staff, lead: character } }, PICTURES, close, { older: before, film: true, words: { ...INVITE, title: `Your ${page.name}, wrapped` } });
        if (closed) player.away();
      } catch (error) { failure = error; repeatOnReturn(error, () => { if (!closed) void start(); }); }
    };
    void start();
  }
  onDestroy(() => { if (!closed) { closed = true; player?.away(); } });
</script>

<!-- The player has its own way for Escape. -->
<dialog use:play aria-label="Your month, wrapped" oncancel={(event) => { event.preventDefault(); if (failure) close(); }} data-wrapped={month}>
  {#if failure}<div class="failure"><ErrorLine error={failure} /><Button variant="secondary" onclick={close}>Close</Button></div>{/if}
</dialog>

<style>
  dialog { width: 100%; max-width: none; height: 100%; max-height: none; margin: 0; padding: 0; border: 0; overflow: hidden; background: none; color: inherit; }
  dialog::backdrop { background: none; }
  dialog > :global(.wrapped) { animation: opens var(--timing-colour-duration) var(--timing-ease); }
  @keyframes opens { from { opacity: 0; transform: scale(1.02); } }
  .failure { display: grid; place-content: center; justify-items: center; gap: var(--space-3); height: 100%; background: var(--surface-1); }
  @media (prefers-reduced-motion: reduce) { dialog > :global(.wrapped) { animation: none; } }
</style>
