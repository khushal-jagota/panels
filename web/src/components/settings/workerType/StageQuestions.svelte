<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { fold } from "../../../lib/motion/fold";
  import { arrive } from "../../../lib/motion/presence";
  import { undoWindow } from "../../../lib/settings/undoWindow";
  import { same } from "../../../lib/settings/workflowEdits";
  import Button from "../../Button.svelte";
  import LockButton from "./LockButton.svelte";

  /* The review questions of a stage: one row each, and one open row that always waits at the end.
     A row saves when the person leaves it. */
  let { questions, onSave, locked, onLock }: {
    questions: readonly string[];
    /** Absent when nobody can edit them. */
    onSave?: (next: string[], from: readonly string[]) => void;
    /** The questions that the memory must not change. Absent when there is no memory. */
    locked?: readonly string[];
    onLock?: (question: string, locked: boolean) => void;
  } = $props();

  type Row = { key: number; text: string; open: boolean; gone: boolean };
  let nextKey = 0;
  const row = (text: string, open = true): Row => ({ key: nextKey++, text, open, gone: false });
  /** The list that the rows were last equal to. */
  let from = untrack(() => questions);
  let rows = $state<Row[]>(untrack(() => questions.map((text) => row(text))));
  let adding = $state("");
  let list = $state<HTMLElement>();

  const live = (): string[] => rows.filter((item) => !item.gone).map((item) => item.text.trim()).filter(Boolean);
  const numbers = $derived(new Map(rows.filter((item) => !item.gone).map((item, index) => [item.key, index + 1])));

  // A newer list from somewhere else waits until the person leaves the rows.
  function follow(): void {
    if (same(questions, from) || list?.contains(document.activeElement)) return;
    from = questions;
    if (!same(live(), questions)) rows = questions.map((text) => row(text));
  }
  $effect(() => { void questions; untrack(follow); });

  function save(): void {
    const next = live();
    if (same(next, from)) return;
    const before = from;
    from = next;
    onSave?.(next, before);
  }

  async function open(added: Row[]): Promise<void> {
    await tick();
    for (const { key } of added) { const item = rows.find((one) => one.key === key); if (item) item.open = true; }
  }
  const linesOf = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  function add(): void {
    const added = linesOf(adding).map((text) => row(text, false));
    adding = "";
    if (!added.length) return;
    rows.push(...added);
    save();
    void open(added);
  }

  /** Lines that a person pastes into a question become questions of their own. */
  function splitLines(item: Row): void {
    if (!item.text.includes("\n")) return;
    const [first = "", ...rest] = linesOf(item.text);
    item.text = first;
    const added = rest.map((text) => row(text, false));
    rows.splice(rows.indexOf(item) + 1, 0, ...added);
    void open(added);
  }

  function remove(item: Row): void {
    item.gone = true;
    save();
  }
  function undo(item: Row): void {
    item.gone = false;
    save();
  }
  /** An empty question goes away without Undo. */
  function drop(item: Row): void {
    item.gone = true;
    item.open = false;
    save();
  }
  function forget(item: Row): void { rows = rows.filter((one) => one.key !== item.key); }

  function fields(): HTMLTextAreaElement[] { return Array.from(list?.querySelectorAll("textarea") ?? []); }
  function key(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }, item: Row | null): void {
    const field = event.currentTarget;
    if (event.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); field.blur(); return; }
    const all = fields();
    if (event.key === "Enter") {
      event.preventDefault();
      if (item) all[all.indexOf(field) + 1]?.focus();
      else add();
    }
    if (event.key === "Backspace" && !field.value && !event.repeat) {
      const near = all[all.indexOf(field) - 1] ?? (item ? all[1] : undefined);
      if (!near) return;
      event.preventDefault();
      near.focus();
    }
  }
  function leave(item: Row): void {
    if (item.gone) return;
    if (item.text.trim()) save();
    else drop(item);
  }

  const tall: Attachment<HTMLTextAreaElement> = (field) => {
    const fit = () => { field.style.height = "auto"; field.style.height = `${field.scrollHeight}px`; };
    $effect(() => { void field.value; void rows.map((item) => item.text); void adding; fit(); });
    let width = field.offsetWidth;
    const sizes = new ResizeObserver(() => { if (field.offsetWidth !== width) { width = field.offsetWidth; fit(); } });
    sizes.observe(field);
    return () => sizes.disconnect();
  };

  onDestroy(() => { if (adding.trim()) add(); else save(); });
</script>

{#if !onSave}
<ol class="questions" data-review-questions>
  {#each questions as question, index (index)}
    <li class="question question--read"><div class="question-in"><span class="question-number">{index + 1}</span><p>{question}</p></div></li>
  {/each}
</ol>
{:else}
<ol class="questions" bind:this={list} data-review-questions onfocusout={() => queueMicrotask(follow)}>
  {#each rows as item (item.key)}
    {@const number = numbers.get(item.key)}
    <li class="question" use:fold={{ open: item.open, onclosed: () => forget(item) }}>
      <div>
        {#if item.gone}
          <div class="question-in" in:arrive={{ from: { opacity: 0 }, timing: "state" }} {@attach undoWindow(() => { item.open = false; })}>
            <span class="question-number"></span>
            <span class="question-gone">Question removed</span>
            <Button variant="ghost" onclick={() => undo(item)}>Undo</Button>
          </div>
        {:else}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="question-in" in:arrive={{ from: { opacity: 0 }, timing: "state" }} onclick={(event) => event.currentTarget.querySelector("textarea")?.focus()}>
            <span class="question-number">{number}</span>
            <textarea rows="1" aria-label={`Review question ${number}`} bind:value={item.text} oninput={() => splitLines(item)} onblur={() => leave(item)} onkeydown={(event) => key(event, item)} {@attach tall}></textarea>
            {#if locked && questions.includes(item.text.trim())}<LockButton locked={locked.includes(item.text.trim())} what={`question ${number}`} onchange={(next) => onLock?.(item.text.trim(), next)} />{/if}
            <button type="button" class="question-remove" aria-label={`Remove question ${number}`} onclick={(event) => { event.stopPropagation(); remove(item); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" /></svg>
            </button>
          </div>
        {/if}
      </div>
    </li>
  {/each}
  <li class="question">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="question-in" onclick={(event) => event.currentTarget.querySelector("textarea")?.focus()}>
      <span class="question-number"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg></span>
      <textarea rows="1" placeholder="Add a question" aria-label="Add a review question" bind:value={adding} oninput={() => { if (adding.includes("\n")) add(); }} onblur={add} onkeydown={(event) => key(event, null)} {@attach tall}></textarea>
    </div>
  </li>
</ol>
{/if}

<style>
  .question--read { cursor:auto; }
  .question--read p { flex:1; min-width:0; margin:0; color:var(--tone-primary); font-size:var(--type-body); line-height:22px; overflow-wrap:anywhere; }
  .questions { margin:0; padding:0; list-style:none; background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); overflow:clip; }
  .question { position:relative; overflow:hidden; cursor:text; }
  .question + .question::before { content:""; position:absolute; z-index:1; top:0; left:40px; right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); }
  .question-in { display:flex; align-items:flex-start; gap:var(--space-2); min-height:44px; padding:11px 10px 11px 12px; transition:background var(--motion-fast) var(--motion-ease); }
  .question-number { flex:none; width:20px; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; line-height:22px; text-align:center; transition:color var(--motion-fast) var(--motion-ease); }
  .question-number svg { display:block; width:15px; height:15px; margin:3.5px auto 0; }
  .question-gone { flex:1; color:var(--tone-tertiary); font-size:var(--type-body); line-height:22px; }
  .question :global(.button) { height:22px; min-height:22px; }
  textarea { flex:1; min-width:0; height:22px; padding:0; border:0; outline:0; resize:none; overflow:hidden; background:transparent; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-body); line-height:22px; }
  textarea::placeholder { color:var(--tone-tertiary); }
  .question:focus-within .question-number { color:var(--accent-bright); }
  .question-remove { position:relative; display:grid; place-items:center; flex:none; width:22px; height:22px; padding:0; border:0; border-radius:var(--radius-sm); background:transparent; color:var(--tone-tertiary); opacity:0; cursor:pointer; transition:opacity var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease), background var(--motion-fast) var(--motion-ease); }
  .question-remove svg { width:14px; height:14px; }
  .question:is(:hover, :focus-within) .question-remove { opacity:1; }
  @media (hover:hover) {
    .question:hover:not(:focus-within, .question--read) .question-in { background:var(--wash-context); }
  }
  @media (hover:hover) { @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .question-remove:hover { background:var(--state-step); color:var(--tone-strong); } } }
  @media (hover:none) { .question-remove { opacity:1; } }
  @media (max-width: 720px) {
    .question-in { min-height:50px; padding-block:14px; }
    textarea { font-size:var(--type-input); }
    .question-remove { opacity:1; }
  }
</style>
