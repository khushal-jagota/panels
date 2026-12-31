<script lang="ts">
  import { onMount } from "svelte";
  import type { PersonalSkills, SavedSkill } from "../../../../server/skills/personal_contracts";
  import { fetchJson } from "../../lib/api";
  import { kept } from "../../lib/keptPage.svelte";
  import { readSkills, skillChoices, type SkillChoice } from "../../lib/personalSkills.svelte";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import AddSkill from "./AddSkill.svelte";
  import FoundSkillRow from "./FoundSkillRow.svelte";
  import SavedSkillRow from "./SavedSkillRow.svelte";

  export type FoundSkillsState = {
    looking: boolean;
    choices: SkillChoice[];
    away: string[];
    onsaved: (saved: SavedSkill) => void;
    onlook: () => void;
  };

  let {
    connectedServices = [],
    hideFound = false,
    onfound,
  }: {
    connectedServices?: readonly { service: string; name: string }[];
    hideFound?: boolean;
    onfound?: (state: FoundSkillsState) => void;
  } = $props();

  const mine = kept("saved-skill-count", 6);
  const found = kept("found-skill-count", 4);
  let skills = $state.raw<PersonalSkills>();
  let choices = $state.raw<SkillChoice[]>([]);
  const simple = $derived(choices.filter(choice => choice.simple));
  const reviewed = $derived(simple.every(choice => choice.picked));
  let copying = $state(false);
  let looking = $state(true);
  let problem = $state<string | null>(null);

  $effect(() => {
    onfound?.({
      looking,
      choices,
      away: skills?.away ?? [],
      onsaved: (saved) => change(saved.name, saved),
      onlook: () => void look(),
    });
  });

  async function look() {
    looking = true;
    problem = null;
    try {
      skills = await readSkills();
      choices = skillChoices(skills);
    } catch (cause) { problem = errorMessage(cause); }
    finally { looking = false; }
  }
  let delivery = $state.raw<{name:string;message:string}[]>([]);
  async function checkDelivery() {
    try { delivery = await fetchJson("/api/personal-skills/delivery"); }
    catch (cause) { problem = errorMessage(cause); }
  }
  onMount(() => {
    void look();
    void checkDelivery();
    const timer = window.setInterval(() => { if (!document.hidden) void checkDelivery(); }, 5000);
    return () => window.clearInterval(timer);
  });

  function reviewAll() {
    found.value = choices.length;
    for (const choice of simple) choice.pick(true);
  }
  async function copyAll() {
    copying = true;
    for (const choice of simple) {
      const saved = await choice.copy();
      if (saved) change(saved.name, saved);
    }
    copying = false;
  }

  function added(items: SavedSkill[]) {
    for (const item of items.reverse()) change(item.name, item, false);
    void checkDelivery();
  }

  function change(name: string, saved: SavedSkill | null, refresh = true) {
    if (!skills) return;
    if (refresh) void checkDelivery();
    const rest = skills.mine.filter(item => item.name !== name);
    skills = { ...skills, mine: saved ? [saved, ...rest] : rest };
    // A change can make the original version available again. Keep other previews open.
    const previous = new Map(choices.map(choice => [choice.name, choice]));
    choices = skillChoices(skills).map(choice => choice.name === name ? choice : previous.get(choice.name) ?? choice);
  }
</script>

<section>
  <h2>Skills</h2>
  {#each delivery as item}
    <p role="status"><b>{item.name}</b> {item.message}</p>
  {/each}
  {#if looking && !skills}<RowSkeletons rows={2} icon label="Loading your skills…" />
  {:else if skills}
    {#each skills.mine.slice(0, mine.value) as item (item.name)}
      <SavedSkillRow {item} {connectedServices} onchange={saved => change(item.name, saved)} />
    {:else}<p>None yet. We recommend as few as possible.</p>{/each}
    {#if skills.mine.length > mine.value}<button type="button" class="disclosure-row more" onclick={() => { mine.value += 12; }}>Show more</button>{/if}
    <AddSkill saved={skills.mine} onadded={added} />
  {/if}
  {#if problem}<p role="alert">{problem} <Button onclick={() => void look()}>Try again</Button></p>{/if}
</section>

{#if !hideFound && (looking || choices.length || skills?.away.length)}
  <section>
    <div class="heading">
      <h2>Found on your computers</h2>
      {#if !looking && simple.length > 1}
        {#if reviewed}
          <Button variant="ghost" disabled={copying || !simple.every(choice => choice.ready)} onclick={() => void copyAll()}>
            {copying ? "Copying…" : `Copy all ${simple.length}`}
          </Button>
        {:else}
          <Button variant="ghost" onclick={reviewAll}>Review all {simple.length}</Button>
        {/if}
      {/if}
    </div>
    {#if looking}<RowSkeletons rows={4} icon label="Looking on your computers…" />
    {:else}
      {#if choices.length}
        <p>Open a skill to read it. Copy it once for every agent on every machine. Later changes on the computer stay there.</p>
        {#each choices.slice(0, found.value) as choice (choice)}
          <FoundSkillRow {choice} onsaved={saved => change(saved.name, saved)} />
        {/each}
        {#if choices.length > found.value}<button type="button" class="disclosure-row more" onclick={() => { found.value += 12; }}>Show more</button>{/if}
      {/if}
      {#each skills?.away ?? [] as computer}<p>{computer} did not answer.</p>{/each}
      {#if skills?.away.length || choices.some(choice => choice.problem || choice.versions.some(item => item.error))}
        <div class="retry"><Button variant="ghost" disabled={copying} onclick={() => void look()}>Look again</Button></div>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .heading { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; padding-right:calc(var(--space-4) - var(--button-pad-x)); }
  section + section { margin-top:var(--page-block-gap); }
  h2 { margin:0 0 var(--space-1); padding:0 var(--space-4); font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-primary); }
  p { margin:0; padding:var(--space-1) var(--space-4) var(--space-2); color:var(--tone-tertiary); font:var(--type-row)/1.5 var(--font-ui); text-wrap:pretty; }
  p[role="alert"] { color:var(--accent-error); }
  .retry { padding:var(--space-1) calc(var(--space-4) - var(--button-pad-x)); }
  .more { position:relative; width:100%; min-height:42px; padding:0 var(--space-4) 0 calc(var(--space-4) + 25px); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-tertiary); font:var(--type-body) var(--font-ui); text-align:start; cursor:pointer; }
</style>
