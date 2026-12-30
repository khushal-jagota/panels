<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { CapturePanel, CaptureWorker } from "../../../desktop/src/bridge";
  import PointSurface from "../components/capture/PointSurface.svelte";

  const panel = (window as Window & { capturePanel?: CapturePanel }).capturePanel;
  let source = $state("");
  let png = $state("");
  let workers = $state.raw<CaptureWorker[]>([]);
  let worker = $state.raw<CaptureWorker>();
  let search = $state("");
  let note = $state("");
  let open = $state(false);
  let index = $state(0);
  let busy = $state(false);
  let receipt = $state("");
  let error = $state("");
  let to = $state<HTMLInputElement>()!;
  let message = $state<HTMLTextAreaElement>()!;
  let matches = $derived(workers.filter(w => (w.title+" "+w.manager).toLowerCase().includes(search.trim().toLowerCase())));

  onMount(() => {
    void panel?.read().then(data => {
      source = data.png;
      workers = data.workers;
      worker = workers.find(w => w.current);
    }).catch(() => error = "Cannot open this window. Press Esc and try again.");
  });
  async function review(result: string) {
    png = result;
    error = "";
    await tick();
    message.focus();
  }
  function choose(w: CaptureWorker) {
    worker = w;
    search = "";
    open = false;
    message.focus();
  }
  function pick(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter" || event.key === "Tab" && !event.shiftKey && search) {
      event.preventDefault();
      if (matches[index]) choose(matches[index]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      index = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % (matches.length || 1);
      void tick().then(() => document.getElementById("choice-"+index)?.scrollIntoView({ block: "nearest" }));
    }
  }
  async function send() {
    if (busy || !panel || receipt || !worker || !png) return;
    busy = true;
    error = "";
    const title = worker.title;
    try {
      const result = await panel.send({ worker, note: note.trim(), png });
      if (result.status === "error") { error = result.reason; return; }
      receipt = result.status === "sent" ? "Sent to " + title : result.status === "queued" ? "Queued for " + title
        : "Send unconfirmed. Check " + title + " before sending again.";
      if (result.status !== "check") window.setTimeout(() => window.close(), 1500);
    } catch { receipt = "Send unconfirmed. Check " + title + " before sending again."; }
    finally { busy = false; }
  }
  function cancel() { if (!busy) window.close(); }
</script>

<svelte:window onkeydown={e => { if (e.key === "Escape" && !e.isComposing) cancel(); }} />
<main>
  {#if receipt}
    <button class="receipt" type="button" onclick={cancel}>{receipt}</button>
  {:else}
    {#if source}
      <PointSurface src={source} outside locked={busy} onpicture={review} resume={() => message.focus()} {cancel} />
    {/if}
    {#if png}
      <section aria-label="Show a Worker">
        <div class="to">
          <label for="worker">To</label>
          <input id="worker" bind:this={to} role="combobox" aria-controls="choices" aria-expanded={open}
            aria-activedescendant={open && matches[index] ? "choice-"+index : undefined}
            autocomplete="off" disabled={busy} placeholder="Choose a Worker" value={open ? search : worker?.title ?? ""}
            onfocus={() => { open = true; index = 0; }} onblur={() => { open = false; search = ""; }}
            oninput={e => { search = e.currentTarget.value; index = 0; worker = undefined; }} onkeydown={pick} />
          {#if worker && !open}<small>{worker.manager}</small>{/if}
          {#if open}
            <div class="capture-workers" id="choices" role="listbox" aria-label="Workers">
              {#each matches as w, i}
                <button type="button" role="option" aria-selected={i === index} id={"choice-"+i} tabindex="-1"
                  onmousedown={e => e.preventDefault()} onclick={() => choose(w)}>
                  <span>{w.title}</span><small>{w.manager}</small>
                </button>
              {:else}
                <span>No matching Workers</span>
              {/each}
            </div>
          {/if}
        </div>
        <div class="line">
          <textarea bind:this={message} rows="2" bind:value={note} disabled={busy} aria-label="Message" placeholder="Add a note…"
            onkeydown={e => {
              if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); to.focus(); return; }
              if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              if (!e.repeat) { if (!worker) to.focus(); else void send(); }
            }}></textarea>
          <button type="button" class="capture-send" disabled={busy || !worker} onclick={send}>{busy ? "Sending…" : "Send ↵"}</button>
        </div>
      </section>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
  {/if}
</main>

<style>
  main { position:fixed; inset:0; display:flex; flex-direction:column; align-items:stretch; justify-content:center;
    padding:20px; font: 14px/1.4 system-ui; color:var(--text,#222); background:color-mix(in srgb,var(--surface-1,white) 92%,#456391); }
  section, .capture-workers, .receipt { color:inherit; background:var(--surface-1,white); border:1px solid #8884; box-shadow:0 6px 24px #121e3317; border-radius:18px; }
  section,.receipt { width:min(600px,95%); align-self:center; padding:10px 16px; }
  .receipt { padding:20px; font:600 16px/1.4 system-ui; }
  .to,.line,.capture-workers button { display:flex; align-items:center; gap:12px; }
  .to { position:relative; border-bottom:1px solid #8883; padding-bottom:6px; }
  label,small { opacity:.67; }
  input,textarea,button { border:0; font:inherit; background:transparent; color:inherit; }
  input,textarea { flex:1; min-width:0; padding:4px 0; outline:none; }
  .to:focus-within { border-color:#2059e9; }
  .capture-workers { position:absolute; bottom:100%; left:-6px; right:-6px; z-index:6; max-height:min(28vh,245px); overflow:auto; padding:6px; }
  .capture-workers button { width:100%; justify-content:space-between; padding:10px; text-align:left; border-radius:11px; }
  .capture-workers button[aria-selected=true] { background:#467dff22; }
  span,small { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
  small { flex:none; max-width:40%; }
  .line { padding-top:7px; align-items:flex-end; }
  textarea { resize:none; font-size:15px; }
  .capture-send { padding:9px 16px; background:#2059e9; border-radius:20px; color:white; font-weight:600; }
  button { cursor:pointer; }
  button:disabled { opacity:.5; cursor:default; }
  p { text-align:center; }
</style>
