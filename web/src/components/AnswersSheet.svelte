<script lang="ts">
  /** Every answer that goes to the agent, in full. The media viewer shows it. */
  import { visible } from "../lib/conversation/connectionCard";
  import type { GoingAnswers } from "../lib/htmlAnswers";

  let { going }: { going: GoingAnswers[] } = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="answers-sheet" data-answers-sheet role="group" aria-label="Your answers" tabindex="0">
  {#each going as { title, answers }}
    <section>
      {#if title}<h2>{visible(title)}</h2>{/if}
      <dl>{#each answers as { name, words }}<div><dt>{visible(name)}</dt><dd>{visible(words)}</dd></div>{/each}</dl>
    </section>
  {:else}
    <p>No answers now.</p>
  {/each}
</div>

<style>
  .answers-sheet { box-sizing:border-box; width:min(520px, 100%); max-height:100%; padding:var(--space-5); overflow-y:auto; overflow-wrap:anywhere; border-radius:var(--radius-lg); background:var(--surface-2); color:var(--tone-primary); font-size:var(--type-row); line-height:20px; }
  .answers-sheet:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); }
  section + section { margin-top:var(--space-5); }
  h2 { margin:0 0 var(--space-1); font-size:var(--type-body); font-weight:500; line-height:20px; color:var(--tone-strong); }
  p { margin:0; }
  dl { display:grid; grid-template-columns:fit-content(40%) minmax(0, 1fr); column-gap:var(--space-5); margin:0; }
  dl > div { display:grid; grid-column:1 / -1; grid-template-columns:subgrid; padding:var(--space-2) 0; }
  dl > div + div { border-top:var(--border-hairline) solid rgb(var(--lift-rgb) / 10%); }
  dt { color:var(--tone-tertiary); }
  dd { margin:0; font-weight:500; color:var(--tone-strong); white-space:pre-wrap; }
</style>
