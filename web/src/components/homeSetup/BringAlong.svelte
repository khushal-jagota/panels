<script lang="ts">
  import type { SkillChoice } from "../../lib/personalSkills.svelte";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import FoundSkillRow from "../skills/FoundSkillRow.svelte";
  import StageMark from "../StageMark.svelte";

  let { choices, away, brought = $bindable(), onback, ondone }: {
    choices: SkillChoice[];
    away: string[];
    brought: boolean;
    onback: () => void;
    ondone: () => Promise<void>;
  } = $props();

  const simple = $derived(choices.filter(choice => choice.simple));
  const all = $derived(simple.every(choice => choice.picked));
  const picked = $derived(choices.filter(choice => choice.picked));
  const computers = $derived(new Set(choices.flatMap(choice => choice.versions.map(skill => skill.computer))));
  let bringing = $state(false);
  let continuing = $state(false);
  let problem = $state<string | null>(null);
  const failed = $derived(picked.some(choice => choice.problem));
  const busy = $derived(bringing || continuing);
  const title = $derived(!brought || bringing ? "Bring your skills." : failed ? "Some did not come." : "They are here.");

  async function bring(list: SkillChoice[]) {
    bringing = true;
    brought = true;
    for (const choice of list) await choice.copy();
    bringing = false;
  }

  async function next() {
    continuing = true;
    problem = null;
    try { await ondone(); } catch (cause) { problem = errorMessage(cause); }
    continuing = false;
  }
</script>

{#snippet lead()}
  {#if !brought}
    We found these on {computers.size === 1 ? [...computers][0] : "your computers"}. We can copy them, so that every agent on every machine has them.
    <span class="advice">We recommend as few as possible. Open a skill to read it.</span>
  {:else if bringing}This takes a moment.
  {:else if failed}You can also try again later in Settings.
  {:else}Every agent on every machine has them. You can change them in Settings.{/if}
{/snippet}

<OfficeStep name="bring" {title} {lead} onback={busy ? undefined : onback} wide>
  <div class="list" aria-busy={bringing}>
    <div class="group">
      <h2>Skills</h2>
      {#if !brought && simple.length > 1}
        <button type="button" aria-label={all ? "Take none of the skills" : "Take all skills without conflicts"}
          onclick={() => { const on = !all; for (const choice of simple) choice.pick(on); }}>{all ? "None" : "All"}</button>
      {/if}
    </div>
    {#if !brought}
      {#each choices as choice (choice)}<FoundSkillRow {choice} />{/each}
      {#each away as computer}<p>{computer} did not answer. Try again in Settings.</p>{/each}
    {:else}
      {#each picked as choice (choice)}
        <div class="row">
          <b>{choice.name}</b>
          {#if choice.copied}<span>✓ Brought</span>
          {:else if choice.problem}<Button disabled={busy} onclick={() => void bring([choice])}>Try again</Button>
          {:else}<span><StageMark state="current-running" aria-hidden="true" />Bringing</span>{/if}
        </div>
        {#if choice.problem}<p role="alert">{choice.problem}</p>{/if}
      {/each}
    {/if}
  </div>
  {#snippet buttons()}
    {#if brought}
      <Button variant="primary" disabled={busy} onclick={() => void next()}>Continue</Button>
    {:else}
      {#if picked.length}
        <Button variant="primary" disabled={busy || picked.some(choice => !choice.ready)} onclick={() => void bring(picked)}>Bring {picked.length}</Button>
      {/if}
      <Button variant={picked.length ? "secondary" : "primary"} disabled={busy} onclick={() => void next()}>Start without them</Button>
    {/if}
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .advice { display:block; margin-top:var(--space-2); color:var(--tone-strong); }
  .list { --tone-secondary:var(--office-card-secondary); --tone-tertiary:var(--office-card-secondary); padding:6px; border-radius:12px; background:var(--surface-1); color:var(--tone-primary); }
  .group, .row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 14px; }
  h2 { margin:0; color:var(--tone-tertiary); font:500 12.5px/18px var(--font-ui); }
  .group button { padding:2px 0; border:0; background:none; color:var(--tone-secondary); font:12.5px/18px var(--font-ui); cursor:pointer; }
  .group button:hover { color:var(--tone-strong); }
  .row { min-height:44px; font:14px/20px var(--font-ui); }
  b { min-width:0; overflow:hidden; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
  .row span { flex:none; display:flex; align-items:center; gap:6px; color:var(--tone-secondary); font-size:13px; }
  .list p { margin:0 14px 10px; color:var(--tone-secondary); font:13px/20px var(--font-ui); }
  .list p[role="alert"] { color:var(--accent-error); }
</style>
