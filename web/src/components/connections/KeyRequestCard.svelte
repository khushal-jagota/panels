<script lang="ts">
  import { getContext, tick, untrack } from "svelte";
  import type { CredentialRequestRowBody } from "../../lib/conversation/view/contracts";
  import { CREDENTIAL_REQUEST_DRAFTS, CREDENTIAL_REQUEST_READ_ONLY, CredentialRequestDraft, pastedKeyNote, type CredentialRequestDrafts } from "../../lib/conversation/credentialRequest.svelte";
  import { CredentialRequestWireError, mutateCredentialRequest } from "../../lib/conversation/wire";
  import LinkedText from "../LinkedText.svelte";
  import ItemIcon from "../conversation/items/ItemIcon.svelte";
  import Fold from "./Fold.svelte";
  import KeyIcon from "./KeyIcon.svelte";
  import NeedCard from "./NeedCard.svelte";

  /* "Needs a key": a program needs the key itself. In the chat, or in Review with `requester`. */
  let { request, requester = null, onanswer }: {
    request: CredentialRequestRowBody;
    requester?: string | null;
    /** The owner saves the key or declines. The queue can drop the request before the answer comes back. */
    onanswer?: () => void;
  } = $props();
  const MOST_CHARACTERS = 16_384;
  const MOST_FILE_BYTES = 65_536;
  const paneReadOnly = getContext<(() => boolean) | undefined>(CREDENTIAL_REQUEST_READ_ONLY);
  const readOnly = $derived(paneReadOnly?.() ?? false);
  const uid = $props.id();
  const paneDrafts = getContext<(() => CredentialRequestDrafts) | undefined>(CREDENTIAL_REQUEST_DRAFTS);
  const draft = $derived.by(() => {
    const cache = paneDrafts?.();
    let value = cache?.get(request.request_id);
    if (!value) { value = new CredentialRequestDraft(request.name); cache?.set(request.request_id, value); }
    return value;
  });
  const current = $derived(draft.local ?? request);
  const waiting = $derived(current.state === "pending");
  const replacement = $derived(current.replacement !== null);
  const fields = $derived(current.auth_kind === "fields" ? current.fields ?? [] : null);
  const complete = $derived(fields ? fields.every(field => draft.fields[field.name]?.trim()) : draft.secret.trim() !== "");
  const hasHelp = $derived(!!(current.help || current.help_url));
  const outcome = $derived({ pending: null, saved: "saved", replaced: "replaced", reused: "already saved", rejected: "declined" }[current.state]);
  let root: HTMLElement;

  // Newer words of the conversation take the place of the answer to a press.
  let before = untrack(() => request);
  $effect.pre(() => {
    if (request === before) return;
    before = request;
    draft.local = null;
  });
  $effect(() => { if (request.state !== "pending") { draft.clearSecret(); draft.helpOpen = false; } });

  function edited(): void { if (!draft.stale) { draft.error = ""; draft.saveFailed = false; } }
  function enter(name: string, value: string): void { draft.fields = { ...draft.fields, [name]: value }; edited(); }
  /** The text of a key file stays in memory only, never in storage. */
  async function chooseFile(name: string, input: HTMLInputElement): Promise<void> {
    const target = draft;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const text = file.size > MOST_FILE_BYTES ? null : await file.text();
    // A save, a decline or another request can settle while the file reads.
    if (target !== draft || target.busy || !waiting) return;
    if (text === null || Array.from(text).length > MOST_CHARACTERS) { target.error = "That file is too large for a key."; return; }
    target.files = { ...target.files, [name]: file.name };
    enter(name, text);
  }
  /** Sends one press. The keyboard stays in the card when the pressed part goes away. */
  async function send(action: Parameters<typeof mutateCredentialRequest>[1], body?: Parameters<typeof mutateCredentialRequest>[2]): Promise<void> {
    const target = draft;
    if (readOnly || target.busy) return;
    const hadFocus = root.contains(document.activeElement);
    target.busy = true;
    target.error = "";
    target.saveFailed = false;
    try {
      if (action === "save" || action === "reject") onanswer?.();
      target.local = await mutateCredentialRequest(current.request_id, action, body);
      target.clearSecret();
      target.stale = false;
      target.reviewed = action === "review";
      if (action !== "review") target.helpOpen = false;
    } catch (problem) {
      if (problem instanceof CredentialRequestWireError && problem.stale) { target.stale = true; target.clearSecret(); }
      target.saveFailed = action === "save" && !target.stale;
      target.error = target.stale && action === "save" ? "This key changed. Review it before replacement. The replacement was not saved."
        : problem instanceof Error ? problem.message : "The request could not be completed.";
    } finally { target.busy = false; }
    await tick();
    if (hadFocus && !root.contains(document.activeElement)) root.querySelector<HTMLElement>("[data-key-focus], [role='status'][tabindex]")?.focus();
  }
  const save = () => void send("save", {
    name: replacement ? current.name : draft.name.trim(),
    value: fields ? Object.fromEntries(fields.map(field => [field.name, draft.fields[field.name] ?? ""])) : draft.secret,
    expected_revision: current.replacement?.revision ?? null
  });
  function keydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !draft.helpOpen) return;
    event.preventDefault(); event.stopPropagation(); draft.helpOpen = false;
  }
</script>

{#snippet icon()}<KeyIcon />{/snippet}
{#snippet note(value: string, bearer: boolean)}
  {@const said = pastedKeyNote(value, bearer)}
  {#if said}<span class="note" class:caution={said.removes} data-credential-key-note>{said.text}</span>{/if}
{/snippet}
{#snippet help()}
  {#if hasHelp}<button type="button" class="help" aria-expanded={draft.helpOpen} aria-controls={`${uid}-help`} onclick={() => { draft.helpOpen = !draft.helpOpen; }}>How to get a key<ItemIcon name="chevron" size={14} /></button>{/if}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div bind:this={root} onkeydown={keydown} data-conversation-row="credential_request" data-credential-request={current.request_id} data-credential-state={current.state}>
  <NeedCard inChat={requester === null} {icon} label="Needs a key" name={current.name} reason={current.use} {requester} {readOnly} busy={draft.busy} error={draft.error || null}
    settled={outcome && `${current.credential?.reference.name ?? current.name} ${outcome}`} delivery={current.delivery} start={help}
    action={draft.stale ? null : { label: draft.busy ? "Saving…" : draft.saveFailed ? "Retry" : replacement ? "Replace key" : "Save key", disabled: !complete || !draft.name.trim(), press: save }}
    onDecline={() => void send("reject")} onRetry={() => void send("retry-delivery")}>
    {#if draft.stale}
      <button type="button" class="button button--secondary review" data-key-focus disabled={draft.busy} onclick={() => void send("review")}>Review current key</button>
    {:else}
      {#if !replacement}
        <label class="field">Key name<input class="box" autocomplete="off" spellcheck="false" disabled={draft.busy} bind:value={draft.name} oninput={edited} /></label>
      {/if}
      {#if fields}
        <span class="from">From {current.provider}</span>
        {#each fields as field, index (field.name)}
          {#if field.file}
            <div class="field"><span aria-hidden="true">{field.name}</span>
              <span class="file">
                <input type="file" hidden data-credential-field-file={field.name} disabled={draft.busy} onchange={event => void chooseFile(field.name, event.currentTarget)} />
                <button type="button" class="button button--secondary" data-credential-field={field.name} data-key-focus={index === 0 ? "" : undefined} aria-label={`Choose a file for ${field.name}`} disabled={draft.busy}
                  onclick={event => (event.currentTarget.previousElementSibling as HTMLInputElement).click()}>{draft.files[field.name] ? "Choose another file" : "Choose file"}</button>
                <span class="file-name">{draft.files[field.name] ?? "No file chosen"}</span>
              </span>
            </div>
          {:else}
            <div class="field"><label for={`${uid}-${field.name}`}>{field.name}</label>
              <input id={`${uid}-${field.name}`} class="box" type="password" data-credential-field={field.name} data-key-focus={index === 0 ? "" : undefined} autocomplete="off" spellcheck="false" disabled={draft.busy}
                value={draft.fields[field.name] ?? ""} oninput={event => enter(field.name, event.currentTarget.value)} />
              {@render note(draft.fields[field.name] ?? "", false)}
            </div>
          {/if}
        {/each}
      {:else}
        <div class="field"><label for={`${uid}-key`}>{replacement ? "New key" : "Key"} from {current.provider}</label>
          <span class="secret">
            <input id={`${uid}-key`} class="box" type={draft.revealed ? "text" : "password"} data-credential-secret data-key-focus autocomplete="off" spellcheck="false" disabled={draft.busy} bind:value={draft.secret} oninput={edited} />
            <button type="button" class="reveal" aria-label={draft.revealed ? "Hide key" : "Show key"} aria-pressed={draft.revealed} disabled={draft.busy} onclick={() => { draft.revealed = !draft.revealed; }}><ItemIcon name="eye" /></button>
          </span>
          {@render note(draft.secret, current.auth_kind === "bearer")}
        </div>
      {/if}
      {#if replacement}<span class="note">{draft.reviewed ? "This is the current key, updated just now. " : ""}Replaces this key everywhere it is used.</span>{/if}
    {/if}
    {#if hasHelp}
      <Fold open={draft.helpOpen} id={`${uid}-help`}><span class="note"><LinkedText text={current.help ?? ""} /> {#if current.help_url}<a href={current.help_url} target="_blank" rel="noreferrer">{current.provider} guide ↗</a>{/if}</span></Fold>
    {/if}
  </NeedCard>
</div>

<style>
  .field { display:grid; grid-template-columns:minmax(0, 1fr); gap:6px; color:var(--cv-t2); font:var(--cv-weight-label) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font); }
  .from { color:var(--cv-t3); font-size:var(--cv-type-code); }
  .box { box-sizing:border-box; width:100%; height:36px; padding:0 var(--cv-s3); border:0; border-radius:var(--cv-r-md); background:var(--cv-field); color:var(--cv-t1); font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono); }
  .box:focus-visible { outline:var(--cv-focus-width) solid var(--cv-accent); outline-offset:0; }
  .secret { position:relative; display:block; }
  .secret .box { padding-inline-end:36px; }
  .reveal { position:absolute; top:4px; right:4px; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--cv-r-sm); background:none; color:var(--cv-t3); cursor:pointer; }
  .reveal:is(:hover, [aria-pressed="true"]) { color:var(--cv-t1); }
  .file { display:flex; flex-wrap:wrap; align-items:center; gap:var(--cv-s2); }
  .file-name { min-width:0; overflow-wrap:anywhere; font-family:var(--cv-mono); font-weight:var(--cv-weight-body); }
  .note { color:var(--cv-t3); font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font); }
  .note.caution { color:var(--cv-caution); }
  .note a { color:var(--cv-t2); }
  .review { justify-self:start; }
  .help { display:inline-flex; align-items:center; gap:2px; padding:0; border:0; background:none; color:var(--cv-t3); font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font); cursor:pointer; }
  .help:hover { color:var(--cv-t1); }
  .help :global(svg) { transition:transform var(--cv-dur-expand) var(--cv-ease-out); }
  .help[aria-expanded="true"] :global(svg) { transform:rotate(90deg); }
  @media (max-width:560px) { .box { font-size:16px; } }
  @media (prefers-reduced-motion:reduce) { .help :global(svg) { transition:none; } }
</style>
