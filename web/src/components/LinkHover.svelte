<script lang="ts">
  /** The one link preview of the window. It listens to the Panels page here, for written links only;
   *  the artifact viewer reports the links inside an artifact. A screen without hover has none.
   *
   *  A Ticket, a Manager and The Boss show the sidebar's own preview. Every other link shows a row.
   *  The pointer can enter the first kind and a sound, because they hold buttons. */
  import { untrack } from "svelte";
  import { enterLinkPreview, leaveLink, leaveLinkPreview, linkHover, linkHoverAvailable, pressLink, watchLinkHover, type HoveredLink } from "../lib/linkHover.svelte";
  import { NEXT_DELAY_MS, OPEN_DELAY_MS, RECENT_MS } from "../lib/linkPreview/config";
  import { describeLink, goneRow, type LinkPreview, type LinkRow, type PreviewHolder } from "../lib/linkPreview/describe";
  import { placeAtLine, type Box } from "../lib/linkPreview/place";
  import { knownTitle, readLink, type LinkFacts } from "../lib/linkPreview/reads";
  import { openPopover, popoverOut } from "../lib/motion/popover";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { isDesktopWindow } from "../lib/stage/frame.svelte";
  import LinkHolderPreview from "./linkPreview/LinkHolderPreview.svelte";
  import LinkPreviewRow from "./linkPreview/LinkPreviewRow.svelte";

  const navigation = navigationApplication();
  const desktop = isDesktopWindow();

  function describe(link: HoveredLink): LinkPreview | null {
    const effective = navigation?.selectors.effective;
    const workspace = effective ? navigation!.presentationFor(effective) : null;
    return describeLink(link.url, {
      page: window.location,
      desktop,
      ticketTitle: (id) => workspace?.rawTicketsById.get(id)?.value.title ?? null,
      isManager: (id) => workspace?.managersById.has(id) === true,
      reviewCount: workspace?.globalCounts?.review ?? null
    });
  }

  type Shown = { link: HoveredLink; preview: LinkPreview; line: Box; switched: boolean };
  let shown = $state.raw<Shown | null>(null);
  /** What the read found, for the link that it was for. */
  let found = $state.raw<{ link: HoveredLink; facts: LinkFacts } | null>(null);
  /** The Ticket or Manager in the preview. It stays while the preview fades out. */
  let holder = $state.raw<PreviewHolder | null>(null);
  let panel = $state<HTMLElement | null>(null);
  let closedAt = -Infinity;

  $effect(() => {
    const link = linkHover.link;
    // What is on screen now is read, not followed: only a new link starts this again.
    return untrack(() => {
      const preview = link && describe(link);
      if (!link || !preview) {
        if (shown) closedAt = performance.now();
        shown = null;
        return;
      }
      if (preview.kind === "holder" && shown?.preview.kind !== "holder") holder = preview.holder;
      const reading = new AbortController();
      // The pointer came back to the preview that is still open.
      const back = shown?.link === link;
      const read = preview.kind === "row" ? preview.read
        : preview.holder.kind === "chief" ? null : { kind: "holder-title" as const, holder: preview.holder };
      // A link to a place in the page that it stands on: the page is open, so nothing is read.
      const { URL: address, title } = link.anchor.ownerDocument;
      if (read?.kind === "html-title" && new URL(address).pathname === read.href) found = { link, facts: { title: title || undefined } };
      else if (read && !(back && found?.link === link)) void readLink(read, reading.signal).then((facts) => { if (!reading.signal.aborted) found = { link, facts }; });
      if (back) return () => reading.abort();
      const recent = shown !== null || performance.now() - closedAt < RECENT_MS;
      const opening = setTimeout(() => {
        if (!link.anchor.isConnected) return;
        if (preview.kind === "holder") holder = preview.holder;
        shown = { link, preview, line: link.line(), switched: shown !== null };
      }, recent ? NEXT_DELAY_MS : OPEN_DELAY_MS);
      return () => { clearTimeout(opening); reading.abort(); };
    });
  });

  const facts = $derived(found && found.link === shown?.link ? found.facts : null);
  const row = $derived.by((): LinkRow | null => {
    if (!shown) return null;
    const { preview, link } = shown;
    if (preview.kind === "holder") {
      return facts?.gone ? goneRow(link.anchor.textContent?.trim() || preview.holder.id, preview.holder.kind === "manager" ? "Manager" : "Ticket") : null;
    }
    if (facts?.gone) return preview.row.object === "app" ? { ...preview.row, title: preview.name } : goneRow(preview.name, "file");
    const title = preview.row.title ?? facts?.title ?? (facts ? preview.name : knownTitle(preview.read) ?? null);
    return { ...preview.row, ...facts?.row, title };
  });
  const file = $derived(shown?.preview.kind === "row" && shown.preview.read && "href" in shown.preview.read ? shown.preview.read.href : "");
  const reading = $derived(facts === null && shown?.preview.kind === "row" && shown.preview.read !== null);
  const enters = $derived(row?.object === "sound");
  const holderLine = $derived(shown?.preview.kind === "holder" && !facts?.gone ? shown.line : null);

  $effect(() => {
    const element = panel;
    const line = shown?.line;
    if (!element || !line) return;
    const opens = !element.matches(":popover-open");
    if (opens) element.showPopover();
    let moves = opens && !untrack(() => shown?.switched);
    const place = () => {
      const { left, top, side } = placeAtLine(line, { width: element.offsetWidth, height: element.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      if (moves) openPopover(element, side);
      moves = false;
    };
    place();
    // A late name can take a second line.
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    return () => sizes.disconnect();
  });

  // The Panels page itself. The artifact viewer watches the links inside an artifact.
  $effect(() => {
    if (linkHoverAvailable()) return watchLinkHover(window, "written");
  });

  function enter(): void { if (shown) enterLinkPreview(shown.link); }
  function press(event: MouseEvent): void {
    const anchor = (shown?.link ?? linkHover.link)?.anchor;
    leaveLink();
    if (anchor?.isConnected) pressLink(anchor, event);
  }
</script>

{#if row && shown}
  <!-- A press on a sound's preview opens the link. Its button plays the sound. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="link-hover popover-panel" class:enters popover="manual" out:popoverOut role={enters ? undefined : "tooltip"} bind:this={panel} data-link-hover
    onpointerenter={enter} onpointerleave={leaveLinkPreview}
    onclick={(event) => { if (!(event.target as Element).closest("button")) press(event); }}>
    {#key shown.link}<LinkPreviewRow {row} href={file} {reading} picture={facts?.picture} />{/key}
  </div>
{/if}
{#if holder}
  <LinkHolderPreview {holder} wanted={linkHover.link !== null} line={holderLine} instant={shown?.switched ?? false} onenter={enter} {press} />
{/if}

<style>
  /* The popover style of the desktop layout stands over this (app.css, "Popovers"). A narrow window
     with a mouse has no such layout, so the row brings the same look. */
  .link-hover {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: var(--popover-radius);
    background: var(--popover-fill);
    box-shadow: var(--popover-shadow);
    pointer-events: none;
    overflow: hidden;
  }
  .link-hover.enters {
    pointer-events: auto;
    cursor: pointer;
  }
</style>
