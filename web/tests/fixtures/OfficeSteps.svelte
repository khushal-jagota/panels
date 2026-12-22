<script lang="ts">
  import Office from "../../src/components/office/Office.svelte";
  import OfficeStep from "../../src/components/office/OfficeStep.svelte";
  let step = $state("first");
  const onback = () => {};
  export function next(): void { step = "second"; }
</script>

<Office>
  {#if step === "first"}<OfficeStep name="first" title="First" {onback} />
  {:else}<OfficeStep name="second" title="Second" {onback} />{/if}
</Office>
