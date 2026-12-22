<script lang="ts">
  /* A repository that is a project already stays ticked, and cannot be chosen again. */
  import { findRepositories, type GitHubRepository } from "../../lib/github/github";

  let { repositories, chosen = $bindable() }: {
    repositories: readonly GitHubRepository[];
    /** The full names that are ticked and not a project yet. */
    chosen: string[];
  } = $props();
  let search = $state("");
  let atEnd = $state(false);
  const found = $derived(findRepositories(repositories, search));

  function toggle(name: string): void {
    chosen = chosen.includes(name) ? chosen.filter(item => item !== name) : [...chosen, name];
  }
  function reachesEnd(event: Event): void {
    const list = event.currentTarget as HTMLElement;
    atEnd = list.scrollTop + list.clientHeight > list.scrollHeight - 16;
  }
</script>

<div class="github-code" data-github-code>
  <label class="github-find">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m15.5 15.5 4 4" /></svg>
    <input bind:value={search} placeholder="Find a repository" aria-label="Find a repository" spellcheck="false" autocomplete="off" />
  </label>
  <div class="github-rows" class:end={atEnd || found.length < 6} role="group" aria-label="Repositories" onscroll={reachesEnd}>
    {#each found as repository (repository.full_name)}
      {@const [owner, name] = repository.full_name.split("/")}
      {@const isProject = repository.project_id !== null}
      <button type="button" role="checkbox" aria-checked={isProject || chosen.includes(repository.full_name)} disabled={isProject}
        onclick={() => toggle(repository.full_name)} data-github-repository={repository.full_name}>
        <b>{name}</b><span>{owner}{isProject ? " · project already" : ""}</span>
        <i>{#if isProject || chosen.includes(repository.full_name)}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.4 2.7 2.7 5.3-6" /></svg>{/if}</i>
      </button>
    {:else}
      <p>{repositories.length === 0 ? "This account has no code that it can change." : "No repository has this name."}</p>
    {/each}
  </div>
</div>

<style>
  .github-code { display:grid; grid-template-columns:minmax(0, 1fr); border-radius:var(--radius-lg); overflow:clip; background:var(--surface-recessed); font-family:var(--font-ui); }
  .github-find { display:flex; align-items:center; gap:9px; height:46px; padding:0 var(--space-4); color:var(--tone-tertiary); background:var(--wash-context); }
  .github-find:focus-within { box-shadow:inset 0 0 0 var(--focus-width) var(--focus-ring); border-radius:var(--radius-lg) var(--radius-lg) 0 0; }
  svg { flex:none; width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .github-find input { flex:1; min-width:0; padding:0; border:0; outline:0; background:none; color:var(--tone-strong); font:var(--type-body) var(--font-ui); }
  .github-find input::placeholder { color:var(--tone-tertiary); }
  .github-rows { display:grid; grid-template-columns:minmax(0, 1fr); max-height:min(296px, 40vh); padding:6px 6px 56px; overflow-y:auto; scrollbar-width:none; mask-image:linear-gradient(#000 calc(100% - 96px), transparent); }
  .github-rows.end { padding-bottom:6px; mask-image:none; }
  .github-rows button { position:relative; display:flex; align-items:center; gap:var(--space-2); height:48px; padding:0 var(--space-3); border:0; border-radius:9px; background:none; color:var(--tone-tertiary); font:var(--type-small) var(--font-ui); text-align:left; cursor:pointer; --focus-offset:calc(-1 * var(--focus-width)); }
  .github-rows button:disabled { opacity:.5; cursor:default; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .github-rows button:not(:disabled):hover { background:var(--wash-context); } }
  .github-rows b { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--tone-strong); font-size:var(--type-body); font-weight:500; }
  .github-rows span { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .github-rows i { flex:none; display:grid; place-items:center; width:20px; height:20px; margin-left:auto; border-radius:6px; background:var(--wash-selected); color:var(--surface-raised); }
  .github-rows [aria-checked="true"] i { background:var(--tone-strong); }
  .github-rows i svg { width:15px; height:15px; stroke-width:2; }
  .github-rows p { margin:0; padding:14px var(--space-3); color:var(--tone-tertiary); font-size:var(--type-row); }
</style>
