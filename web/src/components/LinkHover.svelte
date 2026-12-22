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
  import { knownTitle, readLink, readSentFile, type LinkFacts } from "../lib/linkPreview/reads";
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
      words: wordsOf(link),
      openPage: { path: new URL(link.anchor.ownerDocument.URL).pathname, title: link.anchor.ownerDocument.title },
      ticketTitle: (id) => workspace?.rawTicketsById.get(id)?.value.title ?? null,
      reviewCount: workspace?.globalCounts?.review ?? null
    });
  }
  function wordsOf(link: HoveredLink): string {
    return link.anchor.textContent?.replace(/\s+/g, " ").trim() ?? "";
  }

  type Shown = { link: HoveredLink; preview: LinkPreview; line: Box; switched: boolean };
  let shown = $state.raw<Shown | null>(null);
  /** What the read found, for the preview that it was for. */
  let found = $state.raw<{ shown: Shown; facts: LinkFacts } | null>(null);
  /** The link in the preview of a Ticket or a Manager. It stays while the preview fades out. */
  let holder = $state.raw<{ holder: PreviewHolder; words: string } | null>(null);
  let panel = $state<HTMLElement | null>(null);
  let closedAt = -Infinity;

  $effect(() => {
    const link = linkHover.link;
    // What is on screen now is read, not followed: only a new link starts this again.
    return untrack(() => {
      const described = link && describe(link);
      if (!link || !described) {
        if (shown) closedAt = performance.now();
        shown = null;
        return;
      }
      // The pointer came back to the preview that is still open.
      if (shown?.link === link) return;
      const waiting = new AbortController();
      const recent = shown !== null || performance.now() - closedAt < RECENT_MS;
      const opening = setTimeout(() => void open(link, described, waiting.signal), recent ? NEXT_DELAY_MS : OPEN_DELAY_MS);
      return () => { clearTimeout(opening); waiting.abort(); };
    });
  });

  async function open(link: HoveredLink, described: LinkPreview, signal: AbortSignal): Promise<void> {
    let preview = described;
    if (described.kind === "row" && described.read?.kind === "sent-file") {
      preview = await readSentFile(described.read.href, signal) ?? { ...described, row: goneRow(described.name, "file"), read: null };
    }
    if (signal.aborted || !link.anchor.isConnected) return;
    if (preview.kind === "holder") holder = { holder: preview.holder, words: wordsOf(link) || preview.holder.id };
    shown = { link, preview, line: link.line(), switched: shown !== null };
  }

  // A read belongs to the open preview, so a link that the pointer only crosses starts none.
  $effect(() => {
    const now = shown;
    if (now?.preview.kind !== "row" || !now.preview.read || now.preview.read.kind === "sent-file") return;
    const reading = new AbortController();
    void readLink(now.preview.read, reading.signal).then((facts) => { if (!reading.signal.aborted) found = { shown: now, facts }; });
    return () => reading.abort();
  });

  const facts = $derived(found && found.shown === shown ? found.facts : null);
  const row = $derived.by((): LinkRow | null => {
    if (!shown) return null;
    const { preview } = shown;
    if (preview.kind === "holder") {
      return facts?.gone && holder ? goneRow(holder.words, preview.holder.kind === "manager" ? "Manager" : "Ticket") : null;
    }
    // A picture that does not exist keeps the frame that it opened with.
    if (facts?.gone) return { ...goneRow(preview.name, preview.row.object === "app" ? "Ticket" : "file"), picture: preview.row.picture };
    const title = preview.row.title ?? facts?.title ?? (facts ? preview.name : knownTitle(preview.read) ?? null);
    return { ...preview.row, title };
  });
  const file = $derived(shown?.preview.kind === "row" && shown.preview.read && "href" in shown.preview.read ? shown.preview.read.href : "");
  const reading = $derived(facts === null && shown?.preview.kind === "row" && shown.preview.read !== null);
  const enters = $derived(row?.object === "sound");
  const holderLine = $derived(shown?.preview.kind === "holder" && !facts?.gone ? shown.line : null);

  $effect(() => {
    const element = panel;
    const line = shown?.line;
    // What the read found can change the height. The new place comes in the same frame.
    void row;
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
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    return () => sizes.disconnect();
  });

  // The Panels page itself. The artifact viewer watches the links inside an artifact.
  $effect(() => {
    if (linkHoverAvailable()) return watchLinkHover(window, "written");
  });

  function enter(): void { if (shown) enterLinkPreview(shown.link); }
  function ongone(): void { if (shown?.preview.kind === "holder") found = { shown, facts: { gone: true } }; }
  /** A press on a preview opens its link. A press on a control in it, or one that selected words, does not. */
  function press(event: MouseEvent): void {
    if ((event.target as Element).closest("a, button, input, textarea, select, label, summary")) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && (event.currentTarget as Element).contains(selection.anchorNode)) return;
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
    onclick={press}>
    {#key shown}<LinkPreviewRow {row} href={file} {reading} picture={facts?.picture} />{/key}
  </div>
{/if}
{#if holder}
  <LinkHolderPreview {...holder} line={holderLine} instant={shown?.switched ?? false} onenter={enter} {ongone} {press} />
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
  /* In the desktop app it takes its own presses over the strip that drags the window. */
  .link-hover.enters {
    -webkit-app-region: no-drag;
    pointer-events: auto;
    cursor: pointer;
  }
</style>
