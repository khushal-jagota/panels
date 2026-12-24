<script lang="ts">
  /** One card alone, as Review shows it. `panels structure preview` and `panels ticket preview` draw it. */
  import type { ProposalCard as Card } from "../../lib/proposalCard/layout";
  import ProposalCard from "./ProposalCard.svelte";

  let { title, label, card }: { title: string; label: string; card: Card } = $props();
</script>

<main>
  <h1>{title}</h1>
  <section data-proposal-card>
    <h2>{label}</h2>
    <ProposalCard {card} />
  </section>
</main>

<style>
  :global(html), :global(body), :global(#app) { height:auto; min-height:0; overflow:visible; }
  main { padding:var(--space-4); background:var(--page-ground, var(--stage-ground)); font-family:var(--font-ui); }
  h1 { margin:0 0 var(--space-4); color:var(--tone-strong); font-size:24px; font-weight:600; line-height:30px; }
  section { --card-bleed:var(--page-card-pad); padding:var(--page-card-pad); background:var(--page-card-fill); border:var(--border-hairline) solid var(--page-card-edge); border-radius:var(--page-card-radius); }
  h2 { margin:0 0 var(--space-3); color:var(--tone-tertiary); font-size:12.5px; font-weight:450; line-height:18px; }
</style>
