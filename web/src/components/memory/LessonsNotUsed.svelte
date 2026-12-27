<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSheet from "../settings/SettingsSheet.svelte";

  /* Lessons that a check stopped, and words that the memory could not file. The row asks for nothing, so it has no number. */
  const notUsed = createQuery(() => queries.lessonsNotUsed());
  const lessons = $derived(notUsed.data?.lessons ?? []);
  let sheet: SettingsSheet;
  const WHY = {
    meaning: "It possibly does not say what you mean. If it is right, say it again in your next task.",
    permission: "It lets an agent do more by itself. Your staff never learns that from you.",
    loss: "It accepts a loss or drops a check. Your staff never learns that from you.",
    one_case: "You possibly meant it for one time only. If it is a rule, say so in your next task.",
    not_filed: "If this still counts, say it again in your next task."
  };
  const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
</script>

{#if lessons.length}
  <SettingsRow label="Lessons not used" description="A check stopped these. Nobody works with them." rowId="memory:not-used">
    {#snippet control()}<Button variant="ghost" onclick={() => sheet.open()}>Show</Button>{/snippet}
  </SettingsRow>
{/if}
<SettingsSheet title="Lessons not used" wide scrimCancels bind:this={sheet} onCancel={() => void sheet.close()}>
  <p>A check stopped these. Nobody works with them.</p>
  <ul>
    {#each lessons as lesson (lesson)}
      <li>
        {#each lesson.said as { words, answered } (words)}
          {#if answered}<p class="lesson-answered">You answered: “{answered}”</p>{/if}
          <p>You said: “{words}”</p>
        {/each}
        <p><strong>{lesson.title}</strong></p>
        <p>{lesson.text}</p>
        <p>{WHY[lesson.why ?? "meaning"]}</p>
        <p class="lesson-day">Stopped on {day(lesson.stopped_at)}</p>
      </li>
    {/each}
  </ul>
  <div class="settings-actions"><Button variant="primary" onclick={() => void sheet.close()}>Done</Button></div>
</SettingsSheet>

<style>
  ul { display:grid; gap:var(--space-3); max-height:60vh; overflow-y:auto; margin:0; padding:0; list-style:none; }
  li { display:grid; gap:var(--space-2); padding:var(--space-4); border-radius:var(--radius-md); background:var(--surface-recessed); }
  li .lesson-answered { display:-webkit-box; overflow:hidden; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; color:var(--tone-tertiary); }
  li .lesson-day { color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
