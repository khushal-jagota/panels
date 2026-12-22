<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { onMount, tick, untrack } from "svelte";
  import { floatingPanel } from "../../../../lib/floatingPanel";
  import type { ProposalEditor, OpenDetails } from "../../../../lib/settings/proposalEditor.svelte";
  import { partAt } from "../../../../lib/settings/proposalEdits";
  import { canRemove, fieldsProblem, KIND_NAMES, type PartFields } from "../../../../lib/settings/proposalShapes";
  import Button from "../../../Button.svelte";
  import SettingsSwitch from "../../SettingsSwitch.svelte";

  /* The settings of one part, beside the part. All the changes in one opening are one change. */
  let { editor, details, trigger, onclose }: {
    editor: ProposalEditor;
    details: OpenDetails;
    trigger: VirtualElement;
    /** Escape or Enter closed them, so the part takes the focus back. */
    onclose: () => void;
  } = $props();

  const { path, naming } = untrack(() => details);
  const part = $derived(partAt(editor.proposal, path) ?? partAt(details.was, path)!);
  /** What the person typed stands as they typed it. */
  const now = $derived({ ...(part as unknown as PartFields), ...editor.typed });
  const listKey = $derived(part.kind === "choice" ? "options" : part.kind === "table" ? "columns" : null);
  const list = $derived(listKey ? now[listKey] as string[] : []);
  const problem = $derived(fieldsProblem(editor.typed, part));

  let panel = $state<HTMLElement>();
  let name: HTMLInputElement;
  let guidance = $state<HTMLTextAreaElement>();
  onMount(() => {
    const field = naming ? name : guidance!;
    field.focus({ preventScroll: true });
    if (naming) name.select();
    else field.setSelectionRange(field.value.length, field.value.length);
  });
  $effect(() => {
    void now.guidance;
    if (!guidance) return;
    guidance.style.height = "";
    guidance.style.height = `${guidance.scrollHeight}px`;
  });

  const typed = (event: Event): string => (event.currentTarget as HTMLInputElement).value;
  function count(event: Event): number | undefined {
    const input = event.currentTarget as HTMLInputElement;
    input.value = input.value.replace(/\D/g, "").slice(0, 6);
    return Number(input.value) || undefined;
  }
  async function putList(next: string[], focus: number): Promise<void> {
    editor.put({ [listKey!]: next });
    await tick();
    panel?.querySelectorAll<HTMLInputElement>("[data-list-name]")[focus]?.focus();
  }

  function key(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const field = event.target as HTMLElement;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onclose(); return; }
    if (field.dataset.listName !== undefined) {
      const at = Number(field.dataset.listName);
      if (event.key === "Enter") { event.preventDefault(); void putList([...list, ""], list.length); }
      if (event.key === "Backspace" && !list[at] && list.length > 1) { event.preventDefault(); void putList(list.filter((_, index) => index !== at), Math.max(0, at - 1)); }
      return;
    }
    if (event.key !== "Enter" || !(field instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (field === name) guidance?.focus();
    else onclose();
  }
  function leave(event: FocusEvent): void {
    // The window lost the focus, or the pressed thing takes none, and the details stay.
    if (event.relatedTarget instanceof Node && !panel?.contains(event.relatedTarget)) editor.close();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="popover-panel details" popover="manual" role="dialog" tabindex="-1" aria-label={`Details of ${part.label}`} data-part-details={path}
  bind:this={panel} onkeydown={key} onfocusout={leave} {@attach floatingPanel(trigger, "bottom")}>
  <div class="head">
    <input class="part-field name" type="text" aria-label="Name" placeholder="Name" autocomplete="off" value={now.label} bind:this={name} oninput={(event) => editor.put({ label: typed(event) })} />
    <span>{KIND_NAMES[part.kind]}</span>
  </div>
  <textarea class="words" rows="2" aria-label="What the Worker must write here" placeholder="What must the Worker write here?" value={now.guidance as string} bind:this={guidance} oninput={(event) => editor.put({ guidance: typed(event) })}></textarea>
  {#if part.kind === "text"}
    <div class="set"><span>Limit</span><div><input class="part-field number" inputmode="numeric" aria-label="Limit in characters" placeholder="None" value={now.max_characters ?? ""} oninput={(event) => editor.put({ max_characters: count(event) })} /><i>characters</i></div></div>
  {:else if part.kind === "number"}
    <div class="set"><span>Unit</span><div><input class="part-field fill" type="text" aria-label="Unit" placeholder="None" autocomplete="off" value={now.unit ?? ""} oninput={(event) => editor.put({ unit: typed(event) })} /></div></div>
  {:else if part.kind === "images" || part.kind === "items"}
    <div class="set"><span>How many</span><div>
      <input class="part-field number" inputmode="numeric" aria-label="At least" placeholder="0" value={now.min ?? ""} oninput={(event) => editor.put({ min: count(event) })} /><i>to</i>
      <input class="part-field number" inputmode="numeric" aria-label="At most" placeholder="Any" value={now.max ?? ""} oninput={(event) => editor.put({ max: count(event) })} />
    </div></div>
  {:else if listKey}
    <div class="set set--list"><span>{listKey === "options" ? "Answers" : "Columns"}</span><div>
      {#each list as word, at}
        <input class="part-field fill" type="text" data-list-name={at} aria-label={listKey === "options" ? "Answer" : "Column"} placeholder={listKey === "options" ? "Answer" : "Column"} autocomplete="off" value={word}
          oninput={(event) => editor.put({ [listKey]: list.map((other, index) => (index === at ? typed(event) : other)) })} />
      {/each}
      <Button variant="ghost" class="details-add" aria-label={listKey === "options" ? "Add an answer" : "Add a column"} onclick={() => void putList([...list, ""], list.length)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
      </Button>
    </div></div>
  {/if}
  {#if problem}<p class="problem" role="alert">{problem} The last good value stays.</p>{/if}
  <div class="set"><span>Optional</span><SettingsSwitch label="Optional" checked={now.optional === true} onchange={(next) => editor.put({ optional: next || undefined })} /></div>
  <div class="end">
    <Button variant="ghost" disabled={!editor.canShift(path, -1)} onclick={() => editor.shift(path, -1)}>Move up</Button>
    <Button variant="ghost" disabled={!editor.canShift(path, 1)} onclick={() => editor.shift(path, 1)}>Move down</Button>
    <Button variant="ghost" class="details-remove" disabled={!canRemove(editor.proposal, path)} onclick={() => editor.remove(path)}>Remove</Button>
  </div>
</div>

<style>
  .details { box-sizing:border-box; width:308px; max-width:calc(100vw - 16px); margin:0; padding:10px; overflow:auto; color:var(--tone-primary); }
  @media (max-width: 720px) { .details { border:0; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); } }
  .head { display:flex; align-items:center; gap:var(--space-2); margin-bottom:6px; }
  .head span { padding-right:4px; color:var(--tone-tertiary); font-size:var(--type-small); }
  .part-field { min-width:0; height:28px; margin:0; padding:0 8px; border:0; border-radius:6px; outline:0; background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-small); caret-color:var(--accent-bright); transition:background-color var(--motion-fast) var(--motion-ease); }
  @media (hover:hover) { .part-field:hover { background:var(--state-step); } }
  .part-field:focus { box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); }
  .part-field::placeholder, .words::placeholder { color:var(--tone-tertiary); }
  .name { flex:1; font-size:var(--type-body); font-weight:var(--weight-needs-you); }
  .number { width:56px; background:var(--state-step); text-align:center; font-variant-numeric:tabular-nums; }
  .fill { field-sizing:content; min-width:44px; max-width:150px; background:var(--state-step); }
  .words { box-sizing:border-box; display:block; width:100%; min-height:64px; padding:9px 11px; border:0; outline:0; resize:none; overflow:hidden; border-radius:var(--radius-md); background:var(--popover-well, var(--stage-ground)); color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); line-height:20px; caret-color:var(--accent-bright); }
  .words:focus { box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); }
  .set { display:flex; align-items:center; gap:var(--space-2); min-height:36px; padding:4px 4px 0 8px; color:var(--tone-secondary); font-size:var(--type-small); }
  .set > span { flex:1; }
  .set > div { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
  .set i { color:var(--tone-tertiary); font-style:normal; }
  .set--list { flex-direction:column; align-items:stretch; gap:4px; padding-top:8px; }
  .set--list > div { gap:4px; margin-left:-8px; }
  .problem { margin:4px 8px 0; color:var(--accent-error); font-size:var(--type-small); line-height:18px; }
  .end { display:flex; margin:6px -2px -2px; }
  .end :global(.button) { height:28px; padding:0 9px; font-size:var(--type-small); }
  .end :global(.details-remove) { margin-left:auto; }
  .end :global(.details-remove:not(:disabled)) { color:var(--accent-error); }
  .set :global(.details-add) { width:28px; height:28px; padding:0; }
  .set :global(.details-add svg) { width:16px; height:16px; }
  @media (max-width: 720px) { .part-field, .words { font-size:var(--type-input); } }
</style>
