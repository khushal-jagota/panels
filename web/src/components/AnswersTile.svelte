<script lang="ts">
  /** The answers that go to the agent, as a small page among the files. A press opens them in full. */
  import { visible } from "../lib/conversation/connectionCard";
  import type { GoingAnswers } from "../lib/htmlAnswers";
  import { openMediaViewer } from "../lib/mediaViewer.svelte";

  /** The lines that fit on the small page. */
  const LINES = 5;
  let { going }: { going: GoingAnswers[] } = $props();
  const answers = $derived(going.flatMap((page) => page.answers));
  const lines = $derived(answers.length > LINES ? answers.slice(0, LINES - 1) : answers);
  const oneLine = (text: string) => visible(text).replace(/\s+/g, " ");
</script>

<button type="button" class="answers-tile" class:alone={answers.length === 1} data-answers-tile aria-haspopup="dialog"
  onclick={(event) => openMediaViewer([{ kind: "answers", label: "Your answers", going: () => going }], 0, event.currentTarget)}>
  <span class="spoken">Your answers:</span>
  {#each lines as { name, words }}<span class="line"><span class="name">{oneLine(name)}</span> <span class="words">{oneLine(words)}</span></span>{" "}{/each}
  {#if lines.length < answers.length}<span class="line name">{answers.length - lines.length} more</span>{/if}
</button>

<style>
  .answers-tile { position:relative; flex:none; display:flex; flex-direction:column; justify-content:center; box-sizing:border-box; width:76px; height:76px; padding:var(--space-2); overflow:hidden; border:var(--border-hairline) solid var(--cv-surface-edge); border-radius:10px; background:var(--cv-surface); color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-answers-tile); line-height:11.5px; text-align:start; cursor:pointer; }
  .answers-tile:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); }
  .line { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .name { color:var(--tone-tertiary); }
  .alone .line { white-space:normal; }
  .alone .name { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-answers-tile-name); line-height:15px; }
  .alone .words { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; overflow-wrap:anywhere; font-size:var(--type-small); line-height:17px; }
  .spoken { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
</style>
