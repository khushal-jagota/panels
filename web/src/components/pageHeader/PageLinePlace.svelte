<script lang="ts">
  import { linkLabels } from "../../lib/markdownLinks";
  import type { Snippet } from "svelte";
  import { stageTopLineName, stageTopLineNameShown } from "../../lib/stage/frame.svelte";
  import PhoneTopButton from "../phone/PhoneTopButton.svelte";
  import { phonePageLevel, phonePlace } from "../../lib/pageMove/travel.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import type { StaffOwner } from "../../lib/avatars/avatars.svelte";
  import { workspaceAddress } from "../../lib/workspaceAddress";

  let { mark, facts, factOwner = null, nameOwner = null, stateFact = null }: {
    mark?: Snippet;
    /** A fact with an address is a link. */
    facts: readonly (string | { label: string; href: string })[];
    factOwner?: StaffOwner | null;
    nameOwner?: StaffOwner | null;
    stateFact?: string | null;
  } = $props();
  const words = (fact: string | { label: string } | undefined) => typeof fact === "object" ? fact.label : fact ?? "";
  /** The Back button already says it. */
  const saidByButton = $derived(phonePlace.on && facts.length === 1 && words(facts[0]) === phonePageLevel(phonePlace.hash).label);
  const name = $derived(stageTopLineName.text === words(facts.at(-1)) ? "" : stageTopLineName.text);
</script>

<div class="page-line-place" data-top-line-place>
  <div class="page-facts">
    <PhoneTopButton />
    {#if mark}<span class="page-facts-mark">{@render mark()}</span>{/if}
    <span class="page-facts-text" data-page-facts>{#each saidByButton ? [] : facts as fact, index (index)}{#if index === 0 && factOwner}<a class="page-facts-owner" href={workspaceAddress(factOwner)} data-avatar-gaze><FeltAvatar owner={factOwner} size={20} role="still" /><span class="page-facts-owner-name">{linkLabels(words(fact))}</span></a>{:else if typeof fact === "object"}<a class="page-facts-link" href={fact.href}>{linkLabels(fact.label)}</a>{:else}<span>{linkLabels(fact)}</span>{/if}{/each}</span>
    {#if stateFact}<span class="page-facts-state" data-page-state>{stateFact}</span>{/if}
    {#if name}
      <span class="page-line-name" class:page-line-name--shown={stageTopLineNameShown()} aria-hidden={!stageTopLineNameShown()} data-page-line-name>
        <span class="page-line-name-separator" aria-hidden="true">›</span><span class="page-line-name-text">{#if nameOwner}<FeltAvatar owner={nameOwner} size={20} role="still" class="page-line-name-avatar" />{/if}<span class="page-line-name-words">{linkLabels(name)}</span></span>
      </span>
    {/if}
  </div>
</div>

<style>
  .page-line-place { flex:1 1 auto; min-width:0; }
  .page-facts { display:flex; align-items:center; min-width:0; white-space:nowrap; color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; font-variant-numeric:tabular-nums; }
  /* The mark has a tooltip, so the desktop window must not take it as a drag region. */
  .page-facts-mark { display:inline-flex; flex:none; margin-right:var(--space-2); -webkit-app-region:no-drag; }
  .page-facts-text { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .page-facts-text > :global(* + *) { margin-left:var(--space-3); }
  .page-facts-state { flex:none; margin-left:var(--space-3); color:var(--tone-primary); }
  .page-line-name { display:flex; flex:0 1000 auto; min-width:0; opacity:0; transform:translateX(-6px); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .page-line-name--shown { opacity:1; transform:none; }
  .page-line-name-separator { flex:none; padding-inline:9px; color:var(--tone-faint); }
  .page-line-name-text { display:flex; align-items:center; gap:var(--button-gap); min-width:0; font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); }
  .page-line-name-words { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .page-facts-owner { display:inline-flex; align-items:center; gap:var(--button-gap); max-width:100%; min-width:0; vertical-align:middle; color:inherit; text-decoration:none; -webkit-app-region:no-drag; }
  .page-facts-link { color:inherit; text-decoration:none; -webkit-app-region:no-drag; }
  :is(.page-facts-owner, .page-facts-link):hover { color:var(--tone-strong); }
  .page-facts-owner-name { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  @media (max-width:720px) {
    /* A fact that has no room goes to a second line, which does not show. */
    .page-facts-text { display:flex; flex-wrap:wrap; align-items:center; height:20px; overflow:clip; }
    .page-facts-text > :global(*) { max-width:100%; overflow:hidden; text-overflow:ellipsis; line-height:20px; }
  }
  @media (max-width:265px) { .page-facts-owner-name { display:none; } }
  @media (prefers-reduced-motion: reduce) { .page-line-name { transition:none; } }
</style>
