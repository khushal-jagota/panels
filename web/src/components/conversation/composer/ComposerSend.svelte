<script lang="ts">
  import { getContext } from "svelte";
  import { shownAnswers } from "../../../lib/replyAnswers.svelte";
  import { SeenAnswers } from "../../../lib/seenAnswers";
  const shown = getContext<(() => string) | undefined>(shownAnswers);
  const seen = new SeenAnswers(() => shown?.() ?? "");
  type Attributes = Record<string, string | boolean | undefined>;
  let {
    label,
    title,
    ready,
    sending = false,
    disabled = false,
    asking = false,
    attributes = {},
    onclick
  }: {
    label: string;
    title?: string;
    ready: boolean;
    sending?: boolean;
    disabled?: boolean;
    asking?: boolean;
    attributes?: Attributes;
    onclick: () => void;
  } = $props();
</script>

{#snippet face()}
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
{/snippet}

<!-- Sending leaves the cursor in the field, so a phone's keyboard stays up for the reply. -->
<button
  type="button"
  class="chat-send"
  class:on={ready}
  class:chat-ask-send={asking}
  {...attributes}
  aria-label={label}
  {title}
  aria-busy={sending ? "true" : undefined}
  {disabled}
  {...seen.press}
  onmousedown={(event) => { seen.press.onmousedown(event); event.preventDefault(); }}
  onclick={(event) => { if (!shown || seen.take(event) === shown()) onclick(); }}
>{#if asking}<span class="chat-ask-send-round" aria-hidden="true">{@render face()}</span>{:else}{@render face()}{/if}</button>
