<script lang="ts">
  import SkeletonRegion from "./SkeletonRegion.svelte";
  import { tick, untrack } from 'svelte';
  import { createQuery } from '@tanstack/svelte-query';
  import { kept } from '../lib/keptPage.svelte';
  import { jsonQuery } from '../lib/queryCatalogue';
  import { CATALOG_PAGE_SIZE, CATALOG_ROW_HEIGHT } from '../lib/catalogs/config';
  import { createLongList, holdTopRow } from '../lib/longList/longList';
  import LongListGap from './LongListGap.svelte';
  import type { ArtifactOwnerKind, ArtifactDirectoryPage } from '../lib/catalogs/artifacts';
  import PageIcon from './pageKit/PageIcon.svelte';
  import FileDocument from './FileDocument.svelte';
  import { managedFileTargetFromLinkHref } from '../lib/artifactStrip';
  import { previewHashHref, resolvePreview } from '../lib/filePreview';
  import PagedArtifacts from './PagedArtifacts.svelte';
  let { owner, directory = '', preview = $bindable(null), observeRoot, onFolderChange }: {
    owner: { kind: ArtifactOwnerKind; id: string }; directory?: string; preview: string | null;
    observeRoot?: (revision: string) => void;
    onFolderChange: () => void;
  } = $props();
  const part = untrack(() => `files:${directory}`);
  const requested = kept(`${part}:page`, { identity: "", offset: 0 });
  const top = kept(`${part}:top`, 0);
  const identity = $derived(`${owner.kind}/${owner.id}/${directory}`);
  const offset = $derived(requested.value.identity === identity ? requested.value.offset : 0);
  let revision: string | undefined;
  let heldPage = $state<{ identity: string; page: ArtifactDirectoryPage }>();
  const displayed = $derived(heldPage?.identity === identity ? heldPage.page : undefined);
  const total = $derived(displayed?.total ?? 0);
  const displayedOffset = $derived(displayed?.offset ?? 0);
  const paged = $derived(total > (displayed?.entries.length ?? 0));
  let viewport = $state<HTMLDivElement | null>(null);
  let waiting = $state(false);
  const openFolders = kept<readonly string[]>(`${part}:folders`, []);
  function toggleFolder(path:string) {
    if (openFolders.value.includes(path)) {
      openFolders.value = openFolders.value.filter((open) => open !== path);
      if (preview?.startsWith("managed:" + path + "/")) preview = null;
    }
    else openFolders.value = [...openFolders.value.slice(-63), path];
  }
  /** A file that was open as the person left does not move the page. */
  let pressed = false;
  function reveal(node: HTMLElement) {
    if (!pressed) return;
    pressed = false;
    const observer = new ResizeObserver(() => {
      if (node.classList.contains("prose") && !node.textContent?.trim()) return;
      node.scrollIntoView({block:"nearest"});
      observer.disconnect();
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
  const page = createQuery(() => jsonQuery<ArtifactDirectoryPage>(
    ['artifact-catalog',owner.kind,owner.id,directory,offset],
    `/api/artifact-catalog/${owner.kind}/${encodeURIComponent(owner.id)}?directory=${encodeURIComponent(directory)}&offset=${offset}&limit=${CATALOG_PAGE_SIZE}`));
  let returned = false;
  function returnToTop(): void {
    if (returned || !displayed || !viewport) return;
    returned = true;
    viewport.scrollTop = top.value;
  }
  // An open folder or file stands under its row, and belongs to it.
  const rowNodes = () => [...(viewport?.querySelectorAll<HTMLElement>(':scope > .skeleton-region > .skeleton-content > [data-artifact-page] > *') ?? [])]
    .filter((node) => node.matches('.page-line, .file-row, .root'));
  let list: ReturnType<typeof createLongList> | undefined;
  let release: (() => void) | undefined;
  $effect(() => {
    if (!viewport) return;
    list = createLongList(viewport, rowNodes, () => displayed ? { first: displayedOffset, count: displayed.entries.length, limit: CATALOG_PAGE_SIZE, total,
      rowHeight: CATALOG_ROW_HEIGHT, answered: displayedOffset, ask: (start) => { requested.value = { identity, offset: start }; } } : null, (value) => { waiting = value; });
    return () => list?.destroy();
  });
  $effect.pre(() => {
    displayed;
    untrack(() => { release ??= viewport ? holdTopRow(viewport, rowNodes) : undefined; });
  });
  $effect(() => {
    displayed;
    // The gaps are drawn after the rows, so the place is right only when the whole change is drawn.
    void tick().then(() => { returnToTop(); release?.(); release = undefined; list?.look(); });
  });
  $effect(() => {
    if (!page.data) return;
    if (observeRoot) observeRoot(page.data.revision);
    else if (revision !== undefined && revision !== page.data.revision) onFolderChange();
    revision = page.data.revision;
    heldPage = { identity, page: page.data };
    if (offset >= page.data.total && offset > 0) requested.value = { identity, offset: Math.max(0,Math.floor((page.data.total-1)/CATALOG_PAGE_SIZE)*CATALOG_PAGE_SIZE) };
  });
</script>
<div class="artifact-catalog-window" bind:this={viewport} onscroll={(event) => { if (returned) top.value = event.currentTarget.scrollTop; }} tabindex="-1" style:max-height={!paged ? undefined : directory ? '240px' : '360px'}>
  <LongListGap rows={displayedOffset} rowHeight={CATALOG_ROW_HEIGHT} failed={waiting && page.isError} onretry={() => page.refetch()} />
  {#if page.error && !displayed}<p role="status">Files could not load. <button onclick={() => page.refetch()}>Retry</button></p>{/if}
  <SkeletonRegion shape="rows" loading={page.isFetching && !displayed} loadingText="Loading files…">
  {#key identity}
  <div data-artifact-page class:complete={!paged}>
  {#each displayed?.entries ?? [] as item (item.key)}
    {@const target = managedFileTargetFromLinkHref(item.href)}
    {#if owner.kind === "ticket" && item.directory === "artifacts"}
      <div class="artifact-catalog-children root">
        <PagedArtifacts {owner} directory={item.directory} {onFolderChange} bind:preview />
      </div>
    {:else if item.directory}
      {@const expanded = openFolders.value.includes(item.directory)}
      <button class="page-line folder disclosure-row" type="button" aria-expanded={expanded}
        data-artifact-folder={item.path} onclick={() => toggleFolder(item.directory!)}>
        <PageIcon name={expanded ? "folderOpen" : "folder"} />
        <span class="page-name">{item.path.split("/").at(-1)}</span><span class="page-meta">{item.child_count}</span>
      </button>
      {#if expanded}
        <div class="artifact-catalog-children"><PagedArtifacts {owner} directory={item.directory} {onFolderChange} bind:preview /></div>
      {/if}
    {:else if target}
      {@const expanded = preview === item.key}
      {@const ext = item.kind === "file" ? "" : "." + item.kind}
      <div class="file-row" class:expanded>
        <button type="button" class="page-line file disclosure-row" data-artifact-chip={item.path}
          aria-expanded={expanded} aria-label={item.label + ext}
          onclick={() => { pressed = !expanded; preview = expanded ? null : item.key; }}>
          <PageIcon name={item.kind === 'html' ? 'html' : item.kind === 'csv' ? 'csv' : 'file'} />
          <span class="page-name"><span class="stem">{item.label}</span><span class="page-meta ext">{ext}</span></span>
          {#if !expanded}<span class="eye"><PageIcon name="eye" /></span>{/if}
        </button>
        {#if expanded}
          <a class="viewer" href={previewHashHref(target)} aria-label={`Open ${item.label}${ext} in full viewer`} title="Open in full viewer">
            <PageIcon name="eye" />
          </a>
        {/if}
      </div>
      {#if expanded}
        <div use:reveal class="artifact-catalog-children well" class:prose={["markdown", "table", "text"].includes(resolvePreview(target).kind)}>
          <FileDocument inline {target} />
        </div>
      {/if}
    {:else}
      <span class="page-line" data-artifact-unavailable><span class="page-name">{item.label}</span><span class="page-meta">unavailable</span></span>
    {/if}
  {/each}
  </div>
  {/key}
  </SkeletonRegion>
  <LongListGap rows={Math.max(0, total - displayedOffset - (displayed?.entries.length ?? 0))} rowHeight={CATALOG_ROW_HEIGHT} failed={waiting && page.isError} onretry={() => page.refetch()} />
</div>
<style>
  .artifact-catalog-window { overflow-y:auto; overflow-anchor:none; outline:none; }
  .page-line { color:var(--rail-tone-title); min-height:calc(var(--cv-s6) + var(--cv-s1)); }
  @media (max-width:430px) { .complete > .page-line, .complete > .file-row > .page-line { min-height:var(--button-main-height); } }
  .folder .page-name { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .file .page-name { display:flex; align-items:baseline; }
  .stem { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ext { flex:none; white-space:nowrap; }
  .eye { color:var(--cv-system-ink); opacity:0; transition:opacity var(--list-fade); }
  .file:focus-visible .eye { opacity:1; }
  @media (hover:hover) { .file:hover .eye { opacity:1; } }
  .file-row.expanded { display:flex; background:var(--cv-well); border-radius:var(--cv-r-lg); }
  .file[aria-expanded=true] { padding-right:0; flex:1; }
  .viewer {
    display:grid; align-items:center; padding-inline:var(--cv-s2) var(--list-pad);
    color:var(--cv-system-ink); border-radius:var(--cv-r-lg);
  }
  .viewer:hover, .viewer:focus-visible { color:var(--cv-t2); }
  .viewer:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--cv-focus-offset)); }
  .file[aria-expanded=true] .page-name { display:block; padding-block:var(--cv-s2); text-wrap:wrap; }
  .file[aria-expanded=true] .stem { white-space:normal; }
  .artifact-catalog-children { position:relative; padding-left:calc(var(--cv-mark-slot) + var(--cv-s2)); }
  .artifact-catalog-children.root { padding:0; }
  .artifact-catalog-children:not(.well,.root)::before {
    content:""; position:absolute; inset:var(--cv-s1) auto var(--cv-s1) calc(var(--list-pad) + var(--cv-mark-slot) / 2);
    width:var(--border-hairline); background:var(--cv-line-strong);
  }
  .well {
    margin:var(--cv-s1) var(--cv-s2) var(--cv-s2) var(--list-pad); padding:var(--cv-s3) var(--cv-s4);
    height:var(--file-preview-markdown-max-height); overflow:auto;
    border-radius:var(--cv-r-md); background:var(--surface-recessed); --file-wait-fill:var(--surface-recessed);
  }
  .well.prose { height:auto; min-height:var(--cv-s6); max-height:var(--file-preview-markdown-max-height); }
  .well.prose :global(.visible-file-document), .well :global(.file-preview-markdown-document) { height:auto; padding:0; overflow:visible; }
  .well :global(.markdown > :first-child) { margin-top:0; }
  .well :global(.markdown h3) { font:var(--cv-weight-label) var(--cv-type-prose)/var(--leading-body) var(--cv-font); color:var(--cv-t2); }
  .well :global(.markdown) { font:var(--cv-weight-body) var(--cv-type-prose)/var(--leading-body) var(--cv-font); color:var(--cv-narration-ink); }
  @media (max-width:430px) { .well { padding:var(--cv-s3); } }
</style>
