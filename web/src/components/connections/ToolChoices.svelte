<script lang="ts">
  import { WRITE_ANSWER, message_service } from "../../../../server/shared/message_replies";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import type { ConnectionAccount, ToolChoice, ToolEffect } from "../../../../server/shared/connections";
  import { changePermissions } from "../../lib/connections/connect";
  import { linkLabels } from "../../lib/markdownLinks";
  import { queries } from "../../lib/queryCatalogue";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";
  import RowSkeletons from "./RowSkeletons.svelte";
  import ToolChoiceKeys from "./ToolChoiceKeys.svelte";

  /* Every tool of one account with its choice, under Custom. A group line sets the whole group. */
  let { account }: { account: ConnectionAccount } = $props();
  const client = useQueryClient();
  const read = createQuery(() => queries.connectionTools(account));
  const GROUPS: ReadonlyArray<{ effect: ToolEffect; title: string; words: string }> = [
    { effect: "read", title: "Reading", words: "reading" },
    { effect: "change", title: "Changing", words: "changes" },
    { effect: "delete", title: "Deleting", words: "deletes" },
    { effect: "unknown", title: "Does not say", words: "tools that do not say" },
  ];
  /** Pressed, and not yet in what the home says. */
  let pressed = $state<Record<string, ToolChoice>>({});
  let saves = 0;
  let error = $state<string | null>(null);
  const groups = $derived(GROUPS.map(group => {
    const tools = (read.data?.tools ?? []).filter(tool => tool.effect === group.effect && !(message_service(account.service) && tool.tool === WRITE_ANSWER))
      .map(tool => ({ ...tool, choice: pressed[tool.tool] ?? tool.choice }));
    const same = tools.every(tool => tool.choice === tools[0]?.choice);
    return { ...group, tools, choice: same ? tools[0]?.choice ?? null : null };
  }).filter(group => group.tools.length > 0));

  let pointed = $state<{ effect: ToolEffect; choice: ToolChoice | null } | null>(null);
  const hovers = typeof matchMedia !== "undefined" && matchMedia("(hover:hover) and (pointer:fine)").matches;

  async function set(tools: readonly string[], choice: ToolChoice): Promise<void> {
    const choices = Object.fromEntries(tools.map(tool => [tool, choice]));
    pressed = { ...pressed, ...choices };
    error = null;
    pointed = null;
    saves += 1;
    try {
      await changePermissions(account.account_id, { choices });
      await client.invalidateQueries({ queryKey: ["connection-tools", account.account_id] });
    } catch (problem) {
      error = connectionProblem(problem);
    } finally {
      saves -= 1;
      if (saves === 0) pressed = {};
    }
  }
</script>

{#if read.isError && !read.data}
  <div class="tools-note"><span>Could not load the tools.</span><Button disabled={read.isFetching} onclick={() => void read.refetch()}>Try again</Button></div>
{:else if !read.data}
  <RowSkeletons rows={5} label="Loading tools…" />
{:else if groups.length === 0}
  <p class="tools-note">This service has no tools.</p>
{:else}
  <div class="tools">
    {#each groups as group (group.effect)}
      {@const lit = pointed?.effect === group.effect}
      <div class="tool-group" class:lit>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="tool tool--group" onpointerenter={() => { if (hovers) pointed = { effect: group.effect, choice: null }; }} onpointerleave={() => { pointed = null; }}>
          <span class="tool-name">{group.title}</span>
          <ToolChoiceKeys label={group.title} value={group.choice} onpick={choice => void set(group.tools.map(tool => tool.tool), choice)}
            onpoint={choice => { if (hovers || choice === null) pointed = choice === null && !hovers ? null : { effect: group.effect, choice }; }}
            tips={{ allow: `Allow all ${group.words}`, ask: `Ask first for all ${group.words}`, off: `Turn off all ${group.words}` }} />
        </div>
        {#each group.tools as tool (tool.tool)}
          <div class="tool" class:off={tool.choice === "off"} data-connection-tool={tool.tool}>
            <span class="tool-name" title={linkLabels(tool.description)}>{tool.label}</span>
            <ToolChoiceKeys label={tool.label} value={tool.choice} preview={lit ? pointed?.choice : null} onpick={choice => void set([tool.tool], choice)} />
          </div>
        {/each}
      </div>
    {/each}
  </div>
{/if}
{#if error}<p class="tools-error" role="alert">{error}</p>{/if}

<style>
  .tools { padding-top:var(--space-2); }
  .tool-group + .tool-group { margin-top:var(--space-1); padding-top:var(--space-1); border-top:var(--border-hairline) solid var(--border-color); }
  .tool { display:flex; align-items:center; gap:var(--space-2); min-height:32px; margin:0 calc(-1 * var(--space-2)); padding:0 6px 0 22px; transition:background-color var(--motion-base) var(--motion-ease); }
  .tool--group { padding-left:var(--space-2); }
  .tool-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-row); color:var(--tone-primary); transition:color var(--motion-base) var(--motion-ease); }
  .tool--group .tool-name { font-weight:600; color:var(--tone-strong); }
  .tool.off .tool-name { color:var(--tone-tertiary); }
  .tool-group.lit .tool { background:var(--cv-accent-wash); }
  .tool-group.lit .tool:first-child { border-radius:var(--radius-md) var(--radius-md) 0 0; }
  .tool-group.lit .tool:last-child { border-radius:0 0 var(--radius-md) var(--radius-md); }
  .tools-note { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); margin:0; padding-top:var(--space-3); font-size:var(--type-row); color:var(--tone-tertiary); }
  .tools-error { margin:var(--space-2) 0 0; font-size:var(--type-small); color:var(--accent-error); }
  @media (max-width:720px) { .tool { min-height:40px; padding-left:var(--space-4); } .tool--group { padding-left:var(--space-2); } .tool-name { white-space:normal; line-height:1.3; } }
  @media (prefers-reduced-motion:reduce) { .tool, .tool-name { transition:none; } }
</style>
