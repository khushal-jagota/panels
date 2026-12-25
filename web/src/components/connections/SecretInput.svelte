<script lang="ts">
  /* A text area, because a password field drops the line breaks of a key file such as a .p8. */
  let { value = $bindable(), label, placeholder = "", disabled = false, focus = false, onenter, onescape }: {
    value: string;
    label: string;
    placeholder?: string;
    disabled?: boolean;
    focus?: boolean;
    onenter: () => void;
    onescape?: () => void;
  } = $props();
  function keydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); onenter(); }
    if (event.key === "Escape" && onescape) { event.preventDefault(); event.stopPropagation(); onescape(); }
  }
  /** The browser scrolls to the caret and can stop between two lines. */
  function wholeLine(event: Event): void {
    const field = event.currentTarget as HTMLTextAreaElement;
    const top = Math.round(field.scrollTop / field.clientHeight) * field.clientHeight;
    if (field.scrollTop !== top) field.scrollTop = top;
  }
  const start = (node: HTMLElement) => { if (focus) node.focus(); };
</script>

<textarea class="settings-input private-input secret" rows="1" aria-label={label} {placeholder} {disabled} autocomplete="off" autocapitalize="off" spellcheck="false" bind:value onkeydown={keydown} onscroll={wholeLine} use:start></textarea>

<style>
  /* One line fills the height, so a key file shows no half line. */
  .secret { min-height:0; height:36px; padding-block:0; line-height:36px; overflow:hidden; resize:none; white-space:pre; }
  .secret:not(:placeholder-shown) { -webkit-text-security:disc; }
</style>
