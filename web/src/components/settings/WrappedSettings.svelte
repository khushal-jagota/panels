<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import type { WrappedChoice, WrappedMonth } from "../../../../server/wrapped/contracts";
  import { queries } from "../../lib/queryCatalogue";
  import { loadPictures } from "../../lib/wrapped/draw";
  import { offerWords, openWrapped, problemWords, signIn, STEPS, wrapMonth } from "../../lib/wrapped/month.svelte";
  import { parcel } from "../../lib/wrapped/parcel";
  import { PICTURES } from "../../lib/wrapped/pictures";
  import ErrorLine from "../ErrorLine.svelte";
  import HomeModelRow from "./HomeModelRow.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queryClient } from "../../lib/queryClient";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";

  const SIZE = 150;
  const shelf = createQuery(() => queries.wrapped(true));
  let cloth: ReturnType<typeof loadPictures> | undefined;
  let failure = $state.raw<unknown>(null);

  let saving = $state(false);
  async function choose(choice: WrappedChoice) {
    failure = null;
    saving = true;
    try {
      await mutateJson("/api/wrapped/writer", { method: "PUT", body: choice });
      await queryClient.invalidateQueries({queryKey:["wrapped"]});
    } catch (error) { failure = error; }
    finally { saving = false; }
  }

  function words({ month, type, tokens, counting }: WrappedMonth): string {
    if (type !== null) return type;
    const { running, failed } = shelf.data!;
    if (running?.month === month) return STEPS[running.step];
    if (counting) return "Still counting…";
    const next = offerWords(shelf.data!, tokens);
    return `${failed?.month === month ? problemWords(failed) : "Not wrapped yet."} ${next}${next.endsWith("…") ? "" : "."}`;
  }
  async function press({ month, type }: WrappedMonth): Promise<void> {
    failure = null;
    if (type !== null) { openWrapped(month); return; }
    const { agent } = shelf.data!;
    if (!agent) { signIn(); return; }
    try { await wrapMonth(month, agent.key); } catch (error) { failure = error; }
  }
  const draw = (month: string) => (at: HTMLElement) => { cloth ??= loadPictures(PICTURES.wall, PICTURES.you); void cloth.then(() => at.replaceChildren(parcel(month, SIZE))); };
</script>

<SettingsPage title="Wrapped">
  <SettingsRead error={shelf.error} hasData={shelf.data !== undefined} onRetry={() => shelf.refetch()} loadingText="Looking at your months…" rows={2}>
    {#if shelf.data?.settings}
      {@const settings = shelf.data.settings}
      <HomeModelRow label="Model" description="Writes your monthly page on the home computer." rowId="wrapped:model"
        programs={settings.programs} chosen={settings.choice} model={settings.choice?.model_id ?? null}
        disabled={saving} error={shelf.data.missing?.problem} onchoose={choose} />
    {/if}
    {#if shelf.data?.months.length}
      <ul data-wrapped-shelf>
        {#each shelf.data.months as one (one.month)}
          {@const runs = shelf.data.running?.month === one.month}
          <li>
            <button type="button" disabled={one.type === null && (saving || one.counting || shelf.data.running !== null || shelf.data.missing?.looking === true)} aria-busy={runs || one.counting} data-made={one.type !== null} data-wrapped-month={one.month} onclick={() => void press(one)}>
              <span class="parcel" {@attach draw(one.month)}></span>
              <b>{one.name}</b>
              <small role={runs ? "status" : undefined}>{words(one)}</small>
            </button>
          </li>
        {/each}
      </ul>
    {:else}<p>There is nothing to wrap yet. A month comes here when it ends and there is enough to tell.</p>{/if}
    {#if failure}<ErrorLine error={failure} />{/if}
  </SettingsRead>
</SettingsPage>

<style>
  ul { display:flex; flex-wrap:wrap; gap:var(--space-5); margin:0; padding:0; list-style:none; }
  button { display:block; width:150px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-strong); font:inherit; text-align:left; cursor:pointer; }
  button:disabled { cursor:default; opacity:1; }
  .parcel { display:block; height:150px; margin-left:-10%; transition:transform var(--motion-fast) var(--motion-ease); }
  [data-made="false"] .parcel { opacity:.4; }
  b { display:block; margin-top:6px; font-size:var(--type-body); font-weight:600; }
  small { display:block; color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.35; }
  p { margin:0; color:var(--tone-secondary); font-size:var(--type-body); }
  @media (hover:hover) { button:enabled:hover .parcel { transform:translateY(-4px) rotate(-2deg); } }
  @media (prefers-reduced-motion:reduce) { .parcel { transition:none; } }
</style>
