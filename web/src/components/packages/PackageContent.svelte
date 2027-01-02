<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  import { createQuery } from "../../lib/createQuery";
  import { tick } from "svelte";
  import type { Package, PackageWorkerType } from "../../../../server/packages/contracts";
  import { resolveModelPicker } from "../../lib/conversation/modelPicker";
  import { holdPlace } from "../../lib/motion/holdPlace";
  import { lightsOnChange } from "../../lib/packages/lightsOnChange";
  import { queries } from "../../lib/queryCatalogue";
  import { scrollerOf } from "../../lib/scroller";
  import type { WorkerTypeRecordStage } from "../../lib/types";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import ManagerSetup from "./ManagerSetup.svelte";
  import PackagePath from "./PackagePath.svelte";
  import PackageSection from "./PackageSection.svelte";

  /* What is inside a package: how it works, its types, and all its instructions. One part is open
     at a time. */
  let { source,managerId=null,accounts,choose,editor }: { editor?:import("svelte").Snippet; source: Package; managerId?:string|null; accounts?:Record<string,string>; choose?:(name:string,id:string)=>void } = $props();
  const drivers = createQuery(() => queries.drivers());
  const backends = createQuery(() => queries.backends());

  const count=$derived(source.scripts?.filter(s=>!s.omitted).length??0);
  const facts = $derived([["How it works", source.how_it_works], ["Responsible for", source.responsible_for]] as const);
  const stagesOf = (type: PackageWorkerType) => type.stages as unknown as WorkerTypeRecordStage[];
  const instructions = $derived([
    ...source.instructions,
    ...(source.questions.length ? [{ title: "First questions", text: source.questions.map((question) => `- ${question}`).join("\n") }] : [])
  ]);

  function modelOf({ profile }: PackageWorkerType) {
    const { default_backend, default_model, default_reasoning_effort } = profile as unknown as { default_backend: string; default_model: string; default_reasoning_effort: string | null };
    const view = resolveModelPicker({ backendKey: default_backend, drivers: drivers.data?.drivers, model: default_model, reasoningEffort: default_reasoning_effort, backends: backends.data ?? [] });
    // Another Regular Staff made this suggestion, so the tool can be one that this Regular Staff does not have.
    return { mark: view.backendMark, name: default_model ? view.modelFace : view.backendName, effort: default_model ? view.effortFace : "" };
  }

  const BOOK = "instructions";
  /** At least this much of a part that opens must show under its row. */
  const PEEK_PX = 360;
  const opened = kept<string | null>("opened", null);

  async function toggle(id: string, row: HTMLElement): Promise<void> {
    const section = row.parentElement!;
    const scroller = scrollerOf(section);
    if (!scroller) return;
    const from = row.getBoundingClientRect().top;
    // A held row stands lower than its own place.
    const own = section.getBoundingClientRect().top;
    if (own < from - 1) scroller.scrollTop += own - from;
    opened.value = opened.value === id ? null : id;
    await tick();
    const view = scroller.getBoundingClientRect();
    const dock = section.closest("[data-conversation-dock-state]")?.querySelector(":scope > .conversation-layer")?.getBoundingClientRect().top ?? view.bottom;
    const inside = section.querySelector<HTMLElement>(".inside")?.offsetHeight ?? 0;
    const lowest = Math.min(view.bottom, dock) - row.offsetHeight - Math.min(inside, PEEK_PX) - 16;
    holdPlace(section, scroller, from, opened.value === id ? Math.max(view.top, Math.min(from, lowest)) : from);
  }
</script>

<dl class="facts">
  {#each facts as [name, text] (name)}<div><dt>{name}</dt><dd><span {@attach lightsOnChange(() => text)}>{text}</span></dd></div>{/each}
  {#if count}<div><dt>Runs</dt><dd><button class="runs" onclick={(e)=>e.currentTarget.closest("dl")?.parentElement?.querySelector("[data-scripts]")?.scrollIntoView({block:"start"})}>{count} {count===1?"script":"scripts"} on your computer ›</button></dd></div>{/if}
</dl>
{#if editor}{@render editor()}
{:else if source.connections?.length || count || managerId}
  <ManagerSetup {source} {managerId} title={source.title} {accounts} {choose} />
{/if}
{#if source.ticket_types.length}
  <div class="workers">
    <SettingsSection title="Tasks" first>
      {#each source.ticket_types as { line, definition } (definition.worker_type)}
        {@const id = `type-${definition.worker_type}`}
        <PackageSection {id} title={definition.label} {line} model={modelOf(definition)} open={opened.value === id} onToggle={(row) => void toggle(id, row)}>
          <PackagePath stages={stagesOf(definition)} guidance={typeof definition.guidance === "string" ? definition.guidance : ""} />
        </PackageSection>
      {/each}
    </SettingsSection>
  </div>
{/if}
<div class="book">
  <SettingsSection first>
    <PackageSection id={BOOK} title="Full instructions" open={opened.value === BOOK} onToggle={(row) => void toggle(BOOK, row)}>
      <PackagePath stages={[]} texts={instructions} />
    </PackageSection>
  </SettingsSection>
</div>

<style>
  .runs { border:0;background:none;color:inherit;padding:0;cursor:pointer;font:inherit }
  .facts { display:grid; gap:var(--space-3); margin:var(--space-5) 0 0; }
  .facts > div { display:grid; grid-template-columns:132px minmax(0, 1fr); align-items:baseline; }
  .facts dt { color:var(--tone-tertiary); font-size:var(--type-row); }
  .facts dd { margin:0; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); overflow-wrap:anywhere; text-wrap:pretty; }
  .workers { margin-top:var(--space-6); }
  /* The held rows must not stand above the conversation of a Manager. */
  :is(.workers, .book) { isolation:isolate; }
  .book { margin-top:var(--space-3); }
  @media (max-width: 720px) { .facts > div { grid-template-columns:1fr; gap:2px; } }
</style>
