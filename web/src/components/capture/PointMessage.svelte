<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { ComponentProps } from "svelte";
  import type { CaptureWorker } from "../../../../desktop/src/bridge";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import ComposerSend from "../conversation/composer/ComposerSend.svelte";

  let { people, person = $bindable(), note = $bindable(), busy, send }: {
    people: readonly CaptureWorker[];
    person: CaptureWorker | undefined;
    note: string;
    busy: boolean;
    send: () => void;
  } = $props();

  let open = $state(false);
  let search = $state("");
  let index = $state(0);
  let to = $state<HTMLInputElement>()!;
  let message = $state<HTMLTextAreaElement>()!;
  const id = $props.id();
  const words = $derived(search.trim().toLowerCase());
  const matches = $derived(words ? people.filter(p => (p.title + " " + p.manager).toLowerCase().includes(words)) : people);
  const isWorker = (p: CaptureWorker) => (p.kind ?? "ticket") === "ticket";

  export function focus(): void { message.focus({ preventScroll: true }); }
  onMount(focus);
  function choose(next: CaptureWorker) {
    person = next;
    focus();
  }
  function show() {
    open = true;
    search = "";
    index = Math.max(0, people.indexOf(person!));
    seeRow();
  }
  function seeRow() {
    void tick().then(() => document.getElementById(id + "-" + index)?.scrollIntoView({ block: "nearest" }));
  }
  function pick(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter" || event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      if (matches[index]) choose(matches[index]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      index = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % (matches.length || 1);
      seeRow();
    } else if (event.key === "Escape") {
      // Only the list closes.
      event.preventDefault();
      event.stopPropagation();
      focus();
    }
  }
  function keys(event: KeyboardEvent) {
    if (event.key === "Tab" && !event.shiftKey) { event.preventDefault(); to.focus({ preventScroll: true }); return; }
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    if (person) send(); else to.focus({ preventScroll: true });
  }
</script>

{#snippet face(p: CaptureWorker)}
  {#if p.look}<FeltAvatar look={p.look as ComponentProps<typeof FeltAvatar>["look"]} size={24} role="still" />{/if}
{/snippet}

<section class="card" aria-label="Show your staff" data-composer>
  <div class="to">
    <label for={id}>To</label>
    {#if person && !open}{@render face(person)}{/if}
    <input {id} bind:this={to} role="combobox" aria-controls={id + "-list"} aria-expanded={open}
      aria-activedescendant={open && matches[index] ? id + "-" + index : undefined}
      autocomplete="off" spellcheck="false" disabled={busy} placeholder={person?.title ?? "Choose someone"} value={open ? search : person?.title ?? ""}
      onfocus={show} onblur={() => { open = false; }}
      oninput={e => { search = e.currentTarget.value; index = 0; }} onkeydown={pick} />
    {#if person?.manager && !open}<small>{person.manager}</small>{/if}
  </div>
  {#if open}
    <!-- A press on a row or on the scroll bar keeps the cursor in To. -->
    <div class="names" id={id + "-list"} role="listbox" aria-label="Staff" tabindex="-1" onmousedown={e => e.preventDefault()}>
      {#each matches as p, i (p.id)}
        <button type="button" role="option" class:worker={isWorker(p)} aria-selected={i === index} id={id + "-" + i} tabindex="-1" onclick={() => choose(p)}>
          {@render face(p)}<span>{p.title}</span>{#if words && p.manager}<small>{p.manager}</small>{/if}
        </button>
      {:else}
        <em>No one with that name</em>
      {/each}
    </div>
  {/if}
  <div class="line">
    <textarea bind:this={message} bind:value={note} disabled={busy} aria-label="Message" placeholder="Add a note…" onkeydown={keys}></textarea>
    <ComposerSend label={busy ? "Sending…" : "Send"} title="Send (Enter)" ready={!!person} sending={busy} disabled={busy || !person} onclick={send} />
  </div>
</section>

<style>
  .card { position:relative; box-sizing:border-box; width:min(600px, 100%); padding:6px 6px 6px 16px; border-radius:var(--cv-surface-radius); background:var(--cv-surface); border:1px solid var(--cv-surface-edge);
    box-shadow:var(--shadow-float); color:var(--tone-strong); animation:card-in var(--timing-state-duration) var(--timing-ease); }
  @keyframes card-in { from { opacity:0; } }
  .to { display:flex; align-items:center; gap:10px; height:38px; margin-right:10px; border-bottom:1px solid var(--border-color); font-size:var(--type-body); }
  .to:focus-within { border-color:var(--focus-ring); }
  label, small { color:var(--tone-tertiary); }
  small { flex:none; max-width:40%; font-size:var(--type-small); }
  span, small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  input, textarea { flex:1; min-width:0; margin:0; padding:4px 0; border:0; outline:0; background:none; color:inherit; font:inherit; text-overflow:ellipsis; }
  ::placeholder { color:var(--tone-tertiary); opacity:1; }
  .line { display:flex; align-items:flex-end; gap:12px; padding-top:4px; }
  textarea { height:52px; box-sizing:border-box; padding-top:6px; resize:none; font-size:var(--type-body); line-height:1.45; }
  .names { position:absolute; z-index:3; bottom:calc(100% + 6px); left:-1px; right:-1px; box-sizing:border-box; max-height:min(330px, 50vh); padding:6px; overflow:auto;
    border-radius:var(--popover-radius); background:var(--popover-fill); box-shadow:var(--popover-shadow); }
  .names button { display:flex; align-items:center; gap:10px; width:100%; height:36px; padding:0 var(--popover-row-inset); border:0; border-radius:var(--popover-row-radius); background:none;
    color:var(--tone-strong); font:500 var(--type-row) var(--font-ui); text-align:left; cursor:pointer; }
  .names button.worker { height:32px; padding-left:44px; color:var(--tone-primary); font-weight:400; }
  .names button span { flex:1; min-width:0; }
  .names button[aria-selected=true] { background:var(--surface-selected); }
  em { display:block; padding:8px 10px; font-style:normal; font-size:var(--type-row); color:var(--tone-tertiary); }
  @media (prefers-reduced-motion:reduce) { .card { animation:none; } }
</style>
