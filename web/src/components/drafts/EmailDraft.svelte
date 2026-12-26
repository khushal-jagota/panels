<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { EmailDraft, MailPerson } from "../../../../server/shared/draftProposal";
  import { byteSizeText } from "../../lib/byteSize";
  import { visible } from "../../lib/conversation/connectionCard";
  import { dayAndTime } from "../../lib/drafts/dayAndTime";
  import { queries } from "../../lib/queryCatalogue";

  /* Everything that comes from the email passes `visible`, so the User reads all that goes out. */
  let { ticketId, draftId, email, filesOpen }: { ticketId: string; draftId: string; email: EmailDraft; filesOpen: boolean } = $props();
  const receivers = $derived(([["To", email.to], ["Cc", email.cc], ["Bcc", email.bcc]] as const).filter(([, people]) => people.length));
  const earlier = createQuery(() => ({ ...queries.earlierMessage(ticketId, draftId), enabled: email.is_reply }));
  const answered = $derived(email.is_reply ? earlier.data?.message : null);
  const fileHref = (index: number) => `/api/tickets/${encodeURIComponent(ticketId)}/drafts/${draftId}/files/${index}`;
</script>

{#snippet person({ name, address }: MailPerson)}{#if name}<span class="name">{visible(name)}</span> <span class="address">{visible(address)}</span>{:else}<span class="name">{visible(address)}</span>{/if}{/snippet}
{#snippet file(name: string, bytes: number)}
  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 2H4v12h8V5z" /><path d="M9 2v3h3" /></svg><b>{visible(name)}</b>{#if bytes}<small>{byteSizeText(bytes)}</small>{/if}
{/snippet}

<article class="email" data-email-draft>
  <p class="from"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5" /><path d="m2.5 4.5 5.5 4 5.5-4" /></svg>{email.is_reply ? "Reply" : "Email"}{#if email.from}{" "}from {visible(email.from.address)}{:else}{" "}from an account without a name{/if}</p>
  <h3>{visible(email.subject)}</h3>
  <dl>
    {#each receivers as [label, people] (label)}
      <div><dt>{label}</dt><dd>{#each people as one, index (index)}{#if index},{" "}{/if}{@render person(one)}{/each}</dd></div>
    {/each}
  </dl>
  <div class="body">{visible(email.body)}</div>
  {#if email.files.length}
    <div class="files">
      {#each email.files as { index, name, byte_count } (index)}
        {#if filesOpen}<a class="file email-file" href={fileHref(index)} download={name}>{@render file(name, byte_count)}</a>{:else}<span class="file">{@render file(name, byte_count)}</span>{/if}
      {/each}
    </div>
  {/if}
  {#if email.other.length}<p class="other">Also in this request: {#each email.other as { name, value }, index (name)}{#if index},{" "}{/if}{visible(name)} <span>{visible(value)}</span>{/each}</p>{/if}
  {#if answered}
    <details>
      <summary><span><span class="name">{visible(answered.from.replace(/\s*<.*>$/, "") || answered.from)}</span> wrote{#if answered.at}, {dayAndTime(new Date(answered.at))}{/if}</span></summary>
      <div class="body">{visible(answered.text)}</div>
    </details>
  {:else if email.is_reply && earlier.isFetched}<p class="other">This is a reply to an earlier message.</p>
  {/if}
</article>

<style>
  .email { color:var(--tone-primary); }
  svg { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  .from { display:flex; align-items:center; gap:var(--space-2); margin:0 0 var(--space-3); color:var(--tone-secondary); font-size:var(--type-small); overflow-wrap:anywhere; }
  h3 { margin:0 0 var(--space-2); font-size:20px; font-weight:600; line-height:1.3; color:var(--tone-strong); overflow-wrap:anywhere; }
  dl { display:grid; gap:3px; margin:0 0 22px; font-size:var(--type-row); }
  dl div { display:grid; grid-template-columns:26px minmax(0,1fr); gap:var(--space-2); }
  dt { color:var(--tone-tertiary); }
  dd { margin:0; overflow-wrap:anywhere; }
  .name { color:var(--tone-strong); }
  .address { color:var(--tone-secondary); }
  .body { white-space:pre-wrap; overflow-wrap:anywhere; font-size:15px; line-height:1.62; }
  .files { display:flex; flex-wrap:wrap; gap:var(--space-2); margin-top:18px; }
  .file { display:flex; align-items:center; gap:9px; max-width:100%; padding:var(--space-2) var(--space-3); border-radius:var(--radius-md); background:rgb(var(--lift-rgb) / 6%); color:var(--tone-primary); font-size:13px; text-decoration:none; }
  .email-file { position:relative; isolation:isolate; }
  .file b { min-width:0; font-weight:500; color:var(--tone-strong); overflow-wrap:anywhere; }
  .file small { color:var(--tone-tertiary); font-size:var(--type-small); white-space:nowrap; }
  .other { margin:var(--space-4) 0 0; color:var(--tone-secondary); font-size:13px; overflow-wrap:anywhere; }
  .other span { color:var(--tone-primary); }
  details { margin-top:var(--space-5); font-size:var(--type-row); }
  summary { display:flex; align-items:baseline; gap:var(--space-2); color:var(--tone-secondary); list-style:none; cursor:pointer; }
  summary::-webkit-details-marker { display:none; }
  summary::after { content:"Show"; color:var(--accent-bright); }
  details[open] summary::after { content:"Hide"; }
  details .body { margin-top:var(--space-2); color:var(--tone-secondary); font-size:inherit; }
  @media (max-width:720px) { .file { width:100%; } .file small { margin-left:auto; } }
</style>
