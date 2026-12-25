<script lang="ts">
  /* The repositories of the connected GitHub accounts. One that `taken` has a word for stays ticked. */
  import { findRepositories, type GitHubRepository } from "../../lib/github/github";

  let { repositories, taken, chosen = $bindable() }: {
    repositories: readonly GitHubRepository[];
    taken: (repository: GitHubRepository) => string | null;
    /** The full names that are ticked and not taken. */
    chosen: string[];
  } = $props();
  let search = $state("");
  let atEnd = $state(false);
  const several = $derived(new Set(repositories.map(({ account_id }) => account_id)).size > 1);
  const found = $derived(findRepositories(repositories, search));

  function toggle(name: string): void {
    chosen = chosen.includes(name) ? chosen.filter(item => item !== name) : [...chosen, name];
  }
  function reachesEnd(event: Event): void {
    const list = event.currentTarget as HTMLElement;
    atEnd = list.scrollTop + list.clientHeight > list.scrollHeight - 16;
  }
</script>

<div class="repository-choice" data-repository-choice>
  <label class="find">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m15.5 15.5 4 4" /></svg>
    <input bind:value={search} placeholder="Find a repository" aria-label="Find a repository" spellcheck="false" autocomplete="off" />
  </label>
  <div class="rows" class:end={atEnd || found.length < 6} role="group" aria-label="Repositories" onscroll={reachesEnd}>
    {#each found as repository (repository.full_name)}
      {@const [owner, name] = repository.full_name.split("/")}
      {@const word = taken(repository)}
      {@const ticked = word !== null || chosen.includes(repository.full_name)}
      <button type="button" role="checkbox" aria-checked={ticked} disabled={word !== null}
        onclick={() => toggle(repository.full_name)} data-repository={repository.full_name}>
        <b>{name}</b><span>{owner}{several && repository.account !== null && repository.account !== owner ? `, as ${repository.account}` : ""}{word === null ? "" : ` (${word})`}</span>
        <i>{#if ticked}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.4 2.7 2.7 5.3-6" /></svg>{/if}</i>
      </button>
    {:else}
      <p>{repositories.length === 0 ? "The connected accounts have no code that they can change." : "No repository has this name."}</p>
    {/each}
  </div>
</div>

<style>
  .repository-choice { display:grid; grid-template-columns:minmax(0, 1fr); border-radius:var(--radius-lg); overflow:clip; background:var(--surface-recessed); font-family:var(--font-ui); }
  .find { display:flex; align-items:center; gap:9px; height:46px; padding:0 var(--space-4); color:var(--tone-tertiary); background:var(--wash-context); }
  .find:focus-within { box-shadow:inset 0 0 0 var(--focus-width) var(--focus-ring); border-radius:var(--radius-lg) var(--radius-lg) 0 0; }
  svg { flex:none; width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .find input { flex:1; min-width:0; padding:0; border:0; outline:0; background:none; color:var(--tone-strong); font:var(--type-body) var(--font-ui); }
  .find input::placeholder { color:var(--tone-tertiary); }
  .rows { display:grid; grid-template-columns:minmax(0, 1fr); max-height:min(296px, 40vh); padding:6px 6px 56px; overflow-y:auto; scrollbar-width:none; mask-image:linear-gradient(#000 calc(100% - 96px), transparent); }
  .rows.end { padding-bottom:6px; mask-image:none; }
  .rows button { position:relative; display:flex; align-items:center; gap:var(--space-2); height:48px; padding:0 var(--space-3); border:0; border-radius:9px; background:none; color:var(--tone-tertiary); font:var(--type-small) var(--font-ui); text-align:left; cursor:pointer; --focus-offset:calc(-1 * var(--focus-width)); }
  .rows button:disabled { opacity:.5; cursor:default; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .rows button:not(:disabled):hover { background:var(--wash-context); } }
  .rows b { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--tone-strong); font-size:var(--type-body); font-weight:500; }
  .rows span { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .rows i { flex:none; display:grid; place-items:center; width:20px; height:20px; margin-left:auto; border-radius:6px; background:var(--wash-selected); color:var(--surface-raised); }
  .rows [aria-checked="true"] i { background:var(--tone-strong); }
  .rows i svg { width:15px; height:15px; stroke-width:2; }
  .rows p { margin:0; padding:14px var(--space-3); color:var(--tone-tertiary); font-size:var(--type-row); }
</style>
