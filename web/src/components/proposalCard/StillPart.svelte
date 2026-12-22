<script lang="ts">
  /** A part in its standard look, for the sealed frame of an author's design. It has no buttons,
   *  because the frame gets its HTML and not its code. */
  import { untrack } from "svelte";
  import { cardRows, type CardValue, type ProposalPart } from "../../lib/proposalCard/layout";
  import { setCardContext, type CardContext } from "./context";
  import PartValue from "./PartValue.svelte";

  let { part, value, context }: { part: ProposalPart; value: CardValue; context: CardContext } = $props();
  setCardContext(untrack(() => context));
  const [row] = $derived(cardRows({ structure: [part], design: null, values: { [part.id]: value }, edited_at: null }));
</script>

<div class="sp-box"><div class="sp-card">
  {#if context.edited && part.kind === "html"}<p class="sp-note">This part is from before the edit.</p>{/if}
  {#if row?.kind === "part"}<PartValue part={row.part.part} value={row.part.value} as={row.part.as} />
  {:else if row?.kind === "facts"}<PartValue {part} {value} />{/if}
</div></div>
