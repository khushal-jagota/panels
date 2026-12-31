<script lang="ts">
  import { errorCode, errorMessage } from "../lib/ui";
  import { isPastUnreachable, shownConnection } from "../lib/connectionSign";
  import { connectionNow, isRepeatedRead } from "../lib/repeatedReads";

  let { error }: { error: unknown } = $props();
  const hidden = $derived(isPastUnreachable(error, $shownConnection) || isRepeatedRead(error, $connectionNow));
</script>

{#if !hidden}
<div class="error-line" data-error-code={errorCode(error)}>
  <span class="error-message">{errorMessage(error)}</span>
</div>
{/if}
