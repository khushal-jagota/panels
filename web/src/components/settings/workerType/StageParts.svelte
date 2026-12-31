<script lang="ts">
  import type { Snippet } from "svelte";
  import type { CommandStageDeclaration } from "../../../lib/types";

  /* How an open stage looks: its name, its guidance and its review questions. The page of a Worker
     type puts fields in it, and the page of a package puts plain text in it. */
  let { name = "", nameField, aside, problem, ended = false, afterEnd = false, command, afterFail, guidanceTitle = "Guidance", guidanceAside, guidance, guidanceProblem, facts, reviewer, questions, last }: {
    name?: string;
    nameField?: Snippet;
    aside?: Snippet;
    problem?: Snippet;
    ended?: boolean;
    /** The last stage says something, and it must show. */
    afterEnd?: boolean;
    command?: CommandStageDeclaration;
    /** What happens when the command fails. */
    afterFail?: Snippet;
    guidanceTitle?: string | null;
    /** Stands at the end of the line of the title. */
    guidanceAside?: Snippet;
    guidance: Snippet;
    guidanceProblem?: Snippet;
    /** The text next to the paragraph that the memory writes. */
    facts?: Snippet;
    reviewer?: Snippet;
    questions?: Snippet;
    /** Stands under the questions. */
    last?: Snippet;
  } = $props();
</script>

<div class="stage-head">
  {#if nameField}{@render nameField()}{:else}<h2 class="stage-name">{name}</h2>{/if}
  {@render aside?.()}
</div>
{@render problem?.()}

{#if ended}<p class="stage-end">The work ends here.</p>{/if}
{#if !ended || afterEnd}
  {#if command}
    <section class="part" data-stage-command>
      <h3>Command</h3>
      <div class="command">
        <pre>{command.text}</pre>
        <p>Regular Staff runs this in the worktree, with a limit of {command.time_limit_seconds} seconds{command.safe_to_rerun ? ". Safe to rerun" : ""}.{#if command.secret_names.length}{" "}Keys it can read: {command.secret_names.join(", ")}.{/if}</p>
      </div>
    </section>
    {#if afterFail}
      <section class="part" data-stage-after-fail>
        <h3>After a fail</h3>
        {@render afterFail()}
      </section>
    {/if}
  {/if}
  <section class="part">
    {#if guidanceTitle}<h3>{guidanceTitle}{#if guidanceAside}<span class="guidance-aside">{@render guidanceAside()}</span>{/if}</h3>{/if}
    <div class="guidance worker-type-text">{@render guidance()}</div>
    {@render guidanceProblem?.()}
  </section>
  {#if facts}
    <section class="part" data-stage-facts>
      <h3>Hard facts</h3>
      {@render facts()}
    </section>
  {/if}
  {#if reviewer}
    <section class="part" data-stage-reviewer>
      <h3>Reviewer</h3>
      {@render reviewer()}
    </section>
  {/if}
  {#if questions}
    <section class="part">
      <h3>Review questions</h3>
      {@render questions()}
    </section>
  {/if}
  {@render last?.()}
{/if}

<style>
  .stage-head { display:flex; align-items:center; gap:var(--space-1); min-height:34px; margin-bottom:var(--space-3); }
  .stage-head :global(.page-actions) { margin-right:-7px; }
  .stage-head :global(.stage-name) { flex:1; min-width:0; height:34px; margin:0 0 0 -8px; padding:0 8px; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-primary); font-family:var(--font-ui); font-size:16px; font-weight:var(--weight-title); letter-spacing:-0.005em; text-overflow:ellipsis; transition:background var(--motion-fast) var(--motion-ease), box-shadow var(--motion-fast) var(--motion-ease); }
  h2.stage-name { display:flex; align-items:center; }
  .stage-end { margin:0; color:var(--tone-tertiary); font-size:var(--type-body); }
  .stage-end + .part, .part + .part { margin-top:var(--space-5); }
  .part > h3 { display:flex; align-items:center; min-height:20px; margin:0 0 var(--space-2); font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .guidance-aside { display:flex; align-items:center; gap:var(--space-1); margin-left:auto; }
  .command { padding:var(--space-4) var(--page-card-pad); border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-tertiary); font-size:var(--type-small); }
  .command pre { margin:0 0 var(--space-2); color:var(--tone-primary); font:var(--type-code)/1.6 var(--font-mono); white-space:pre-wrap; overflow-wrap:anywhere; }
  .command p { margin:0; }

  .guidance, .part :global(.stage-facts) { border-radius:var(--page-card-radius); background:var(--stage-ground); transition:box-shadow var(--motion-fast) var(--motion-ease); }
  .guidance:focus-within:has(:global(.ed)), .part :global(.stage-facts:focus-within) { box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); }
  :is(.guidance, .part :global(.stage-facts)) :global(:is(.ed, .stage-text)) { min-height:52px; padding:var(--space-4) var(--page-card-pad); border-radius:inherit; outline:0; }
  .guidance :global(.ed:is(:empty, [data-empty="true"])::before) { float:left; height:0; color:var(--tone-tertiary); font-style:normal; pointer-events:none; }
  @media (max-width: 720px) {
    .stage-head :global(.stage-name) { height:40px; font-size:20px; }
    .part > h3 { margin-left:var(--stage-label-indent, var(--page-card-pad)); }
    .guidance { font-size:var(--type-input); }
    .guidance :global(:is(.ed, .stage-text)) { padding:14px 16px; }
  }
</style>
