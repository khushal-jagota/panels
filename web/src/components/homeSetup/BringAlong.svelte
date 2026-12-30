<script lang="ts">
  import type { SkillChoice } from "../../lib/personalSkills.svelte";
  import { connectService } from "../../lib/connections/connect";
  import {
    foundDisplayName,
    foundReason,
    foundWhere,
    type ConnectionChoice,
  } from "../../lib/connections/found.svelte";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import FoundSkillRow from "../skills/FoundSkillRow.svelte";
  import StageMark from "../StageMark.svelte";

  let { choices, connectionChoices = [], away, brought = $bindable(), onback, ondone }: {
    choices: SkillChoice[];
    connectionChoices?: ConnectionChoice[];
    away: string[];
    brought: boolean;
    onback: () => void;
    ondone: () => Promise<void>;
  } = $props();

  const simple = $derived(choices.filter(choice => choice.simple));
  const all = $derived(simple.every(choice => choice.picked));
  const pickedSkills = $derived(choices.filter(choice => choice.picked));
  const pickedConnections = $derived(connectionChoices.filter(choice => choice.picked));
  const totalPicked = $derived(pickedSkills.length + pickedConnections.length);
  const computers = $derived(
    new Set([
      ...choices.flatMap(choice => choice.versions.map(skill => skill.computer)),
      ...connectionChoices.map(choice => choice.item.computer),
    ]),
  );
  let bringing = $state(false);
  let continuing = $state(false);
  let problem = $state<string | null>(null);
  const failed = $derived(
    pickedSkills.some(choice => choice.problem) || pickedConnections.some(choice => choice.problem),
  );
  const busy = $derived(bringing || continuing);
  const hasSkills = $derived(choices.length > 0);
  const hasConnections = $derived(connectionChoices.length > 0);
  const title = $derived(
    !brought || bringing
      ? hasSkills && hasConnections
        ? "Bring your skills and connections."
        : hasConnections
          ? "Bring your connections."
          : "Bring your skills."
      : failed
        ? "Some did not come."
        : "They are here.",
  );

  function promptConnect(choice: ConnectionChoice): void {
    const item = choice.item;
    if (item.known_service) {
      connectService({
        service: item.known_service.service,
        name: item.known_service.name,
        ...(choice.promptWay === "key" ? { initialWay: "key" } : {}),
      });
      return;
    }
    connectService({
      service: null,
      name: foundDisplayName(item),
      mcpAddress: choice.promptAddress ?? (item.host ? `https://${item.host}/` : ""),
      initialWay: choice.promptWay,
    });
  }

  async function bring(skillsList: SkillChoice[], connsList: ConnectionChoice[]) {
    bringing = true;
    brought = true;
    for (const choice of skillsList) await choice.copy();
    for (const choice of connsList) await choice.copy();
    bringing = false;
    const firstPrompt = connsList.find(choice => choice.needsPrompt);
    if (firstPrompt) promptConnect(firstPrompt);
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
    {#if hasSkills}<span class="advice">We recommend as few as possible. Open a skill to read it.</span>{/if}
  {:else if bringing}This takes a moment.
  {:else if failed}You can also try again later in Settings.
  {:else}Every agent on every machine has them. You can change them in Settings.{/if}
{/snippet}

<OfficeStep name="bring" {title} {lead} onback={busy ? undefined : onback} wide>
  <div class="list" aria-busy={bringing}>
    {#if hasSkills}
      <div class="group">
        <h2>Skills</h2>
        {#if !brought && simple.length > 1}
          <button type="button" aria-label={all ? "Take none of the skills" : "Take all skills without conflicts"}
            onclick={() => { const on = !all; for (const choice of simple) choice.pick(on); }}>{all ? "None" : "All"}</button>
        {/if}
      </div>
      {#if !brought}
        {#each choices as choice (choice)}<FoundSkillRow {choice} />{/each}
      {:else}
        {#each pickedSkills as choice (choice)}
          <div class="row">
            <b>{choice.name}</b>
            {#if choice.copied}<span>✓ Brought</span>
            {:else if choice.problem}<Button disabled={busy} onclick={() => void bring([choice], [])}>Try again</Button>
            {:else}<span><StageMark state="current-running" aria-hidden="true" />Bringing</span>{/if}
          </div>
          {#if choice.problem}<p role="alert">{choice.problem}</p>{/if}
        {/each}
      {/if}
    {/if}

    {#if hasConnections}
      <div class="group" class:spaced={hasSkills}>
        <h2>Connections</h2>
      </div>
      {#if !brought}
        {#each connectionChoices as choice (choice.id)}
          <label class="conn-row" class:disabled={!choice.selectable}>
            <input type="checkbox" disabled={!choice.selectable} checked={choice.picked}
              onchange={event => choice.pick((event.currentTarget as HTMLInputElement).checked)} />
            <ServiceIcon service={choice.item.known_service?.service ?? `mcp:${choice.item.host ?? choice.item.name}`} name={choice.name} />
            <span class="conn-info">
              <b>{choice.name}</b>
              <small>{choice.copyable ? foundWhere(choice.item) : foundReason(choice.item)}</small>
            </span>
            {#if !choice.copyable && choice.connectable}<small class="hint">Asks after Bring</small>{/if}
          </label>
        {/each}
      {:else}
        {#each pickedConnections as choice (choice.id)}
          <div class="row">
            <b>{choice.name}</b>
            {#if choice.copied}<span>✓ Brought</span>
            {:else if choice.needsPrompt}<Button disabled={busy} onclick={() => promptConnect(choice)}>Connect</Button>
            {:else if choice.problem}<Button disabled={busy} onclick={() => void bring([], [choice])}>Try again</Button>
            {:else}<span><StageMark state="current-running" aria-hidden="true" />Bringing</span>{/if}
          </div>
          {#if choice.problem}<p role="alert">{choice.problem}</p>{/if}
        {/each}
      {/if}
    {/if}

    {#if !brought}
      {#each away as computer}<p>{computer} did not answer. Try again in Settings.</p>{/each}
    {/if}
  </div>
  {#snippet buttons()}
    {#if brought}
      <Button variant="primary" disabled={busy} onclick={() => void next()}>Continue</Button>
    {:else}
      {#if totalPicked}
        <Button variant="primary" disabled={busy || pickedSkills.some(choice => !choice.ready)} onclick={() => void bring(pickedSkills, pickedConnections)}>Bring {totalPicked}</Button>
      {/if}
      <Button variant={totalPicked ? "secondary" : "primary"} disabled={busy} onclick={() => void next()}>Start without them</Button>
    {/if}
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .advice { display:block; margin-top:var(--space-2); color:var(--tone-strong); }
  .list { --tone-secondary:var(--office-card-secondary); --tone-tertiary:var(--office-card-secondary); padding:6px; border-radius:12px; background:var(--surface-1); color:var(--tone-primary); }
  .group, .row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 14px; }
  .group.spaced { margin-top:var(--space-2); }
  h2 { margin:0; color:var(--tone-tertiary); font:500 12.5px/18px var(--font-ui); }
  .group button { padding:2px 0; border:0; background:none; color:var(--tone-secondary); font:12.5px/18px var(--font-ui); cursor:pointer; }
  .group button:hover { color:var(--tone-strong); }
  .row { min-height:44px; font:14px/20px var(--font-ui); }
  .conn-row { display:flex; align-items:center; gap:10px; min-height:44px; padding:6px 14px; border-radius:8px; cursor:pointer; font:14px/20px var(--font-ui); }
  .conn-row.disabled { opacity:.75; cursor:default; }
  .conn-info { flex:1; min-width:0; display:flex; flex-direction:column; gap:1px; }
  .conn-info small, .hint { color:var(--tone-secondary); font-size:12.5px; line-height:17px; }
  b { min-width:0; overflow:hidden; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
  .row span { flex:none; display:flex; align-items:center; gap:6px; color:var(--tone-secondary); font-size:13px; }
  .list p { margin:0 14px 10px; color:var(--tone-secondary); font:13px/20px var(--font-ui); }
  .list p[role="alert"] { color:var(--accent-error); }
</style>
