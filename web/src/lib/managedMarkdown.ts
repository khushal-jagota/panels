import { mediaSizeOf, type MediaSize } from "./mediaFrame";
import { pictureBoxStyle } from "./pictureSize";
import { openMediaViewer } from "./mediaViewer.svelte";
import type { MessageMedia } from "./chatMediaPreview";
import type { MarkdownPresentationController } from "./markdown/textLocation";
import { mount, unmount } from "svelte";
import { FILED_PAGE } from "../../../server/tickets/logic/proposal_parts/addresses.ts";
import ChatChart from "./markdown/charts/ChatChart.svelte";
import LivePage from "../components/proposalCard/LivePage.svelte";
import FilePreview from "../components/FilePreview.svelte";
import ManagedMarkdownRegion from "../components/ManagedMarkdownRegion.svelte";
import { isManagedFile, resolvePreview, targetFromHref, resolveMarkdownHref, previewHashHref } from "./filePreview";
import { parseMarkdown, renderMarkdownToElement, renderParsedMarkdown, markdownChartForElement } from "./markdownPipeline";
import { serializeMarkdownDomToSource } from "./markdownSerialize";
import { parseMarkdownInWorker } from "./markdown/workerClient";
import { MARKDOWN_GROUP_WEIGHT, MARKDOWN_WORKER_THRESHOLD } from "./markdown/config";
import type { MarkdownTreeNode, ParsedMarkdown } from "./markdown/contracts";
import { observeVisibleContent, holdVisibleContentHeight, resetVisibleContentHeight } from "./visibleContent";
import { registerMarkdownCopyRange } from "./markdown/copy";
import { presentCodeBlock } from "./markdown/codeBlocks";
import { prepareAgentText, presentAgentText } from "./markdown/agentText";
import { repairStreamingText } from "./markdown/streamingText";

export type ReadOnlyManagedMarkdownInput = Readonly<{
  source: unknown;
  emptyText: string;
  depth: number;
  visited: readonly string[];
  baseHref?: string;
}>;

export interface ReadOnlyManagedMarkdownSurface {
  readonly mode: "read-only";
  update(input: ReadOnlyManagedMarkdownInput): void;
  destroy(): void;
}

export interface EditableManagedMarkdownSurface {
  readonly mode: "editable";
  update(source: unknown): void;
  hasChanges(): boolean;
  read(): string;
  refreshEmptyState(): void;
  destroy(): void;
}

type MountedPreview = {
  slot: HTMLElement;
  component: Record<string, unknown>;
  unmounted: boolean;
  stopCopy?: () => void;
};

/** The first blocks of a streamed reply, which no later text can change. */
type FinishedBlocks = { source: string; presentedLength: number; nodeCount: number };

type ReadOnlyRenderInput = {
  source: string;
  emptyText: string;
  depth: number;
  visited: string[];
  baseHref?: string;
};

const LIVE_PAGE_ADDRESS = new RegExp(`^${FILED_PAGE}$`, "i");
const LIVE_PAGE_LINE = new RegExp(`!\\[[^\\n]*\\]\\(${FILED_PAGE}\\)`, "i");
/** A long text comes and goes with the scroll, and a live page in it would start again each time. */
export function rendersInWindows(text: string): boolean {
  return text.length >= MARKDOWN_WORKER_THRESHOLD && !LIVE_PAGE_LINE.test(text);
}

/** `standsApart` names the pictures that a row beside the text shows. The text keeps a link to each. */
type EditableOptions = { mode: "editable"; standsApart?: (address: string) => boolean };
type ManagedMarkdownMode = "read-only" | "editable";

const EDITABLE_CARET_GUARD = "\u200b";
const SOURCE_UNSET = Symbol("source-unset");
let nextChartIdentity = 0;

const STREAMING_ROW_SELECTOR = '.c2-streaming, [data-conversation-row="streaming"]';

export function presentsCodeBlocks(host: Pick<Element, "closest">): boolean {
  return host.closest(".chat-thread") !== null;
}

export function presentsAgentText(host: Pick<Element, "closest">): boolean {
  return host.closest('.chat-thread .chat-a, .chat-thread [data-conversation-row="streaming"]') !== null;
}

export function presentedSource(host: Pick<Element, "closest">, source: string): string {
  if (!presentsAgentText(host)) return source;
  const agent = prepareAgentText(source);
  return host.closest(STREAMING_ROW_SELECTOR) !== null ? repairStreamingText(agent) : agent;
}

/** Where the last block starts that no text before it can hold. A list item can join a list above a blank line. */
function lastBlockBoundary(source: string): number {
  let boundary = 0;
  let fences = 0;
  let afterBlank = false;
  let at = 0;
  // The last line has no end yet, so it can still become a list item.
  for (const line of source.split("\n").slice(0, -1)) {
    if (afterBlank && fences % 2 === 0 && /^\S/.test(line) && !/^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(line)) boundary = at;
    if (/^ {0,3}(```|~~~)/.test(line)) fences += 1;
    afterBlank = line.trim() === "";
    at += line.length + 1;
  }
  return boundary;
}

export function createManagedMarkdownSurface(
  host: HTMLElement,
  options: { mode: "read-only"; linkedMedia?: MessageMedia; linksStay?: boolean; mediaLinksStay?: boolean; onRendered?: () => void; presentation?: MarkdownPresentationController }
): ReadOnlyManagedMarkdownSurface;

export function createManagedMarkdownSurface(
  host: HTMLElement,
  options: EditableOptions
): EditableManagedMarkdownSurface;

export function createManagedMarkdownSurface(
  host: HTMLElement,
  options: { mode: ManagedMarkdownMode; standsApart?: EditableOptions["standsApart"]; linkedMedia?: MessageMedia; linksStay?: boolean; mediaLinksStay?: boolean; onRendered?: () => void; presentation?: MarkdownPresentationController }
): ReadOnlyManagedMarkdownSurface | EditableManagedMarkdownSurface {
  const mode = options.mode;
  const previews = new Map<HTMLElement, MountedPreview>();
  const imageObservers = new Map<HTMLImageElement, () => void>();
  const codeBlocks = new Map<HTMLElement, ReturnType<typeof presentCodeBlock>>();
  let destroyed = false;
  let observer: MutationObserver | null = null;
  let observerConnected = false;
  let lastReadOnlyInput: ReadOnlyRenderInput | null = null;
  let lastPaintedSource: string | typeof SOURCE_UNSET = SOURCE_UNSET;
  let dirtySincePaint = false;
  let parsing: AbortController | null = null;
  let pendingStreamingInput: ReadOnlyRenderInput | null = null;
  let stopVirtualDocument: (() => void) | null = null;
  let renderGeneration = 0;
  let finishedBlocks: FinishedBlocks | null = null;
  let rendering = false;
  function rendered(): void { rendering = false; options.onRendered?.(); options.presentation?.rendered(); }
  let documentRegion: ReturnType<typeof ManagedMarkdownRegion> | null = null;

  function cancelReadOnlyWork(keepPendingStreaming = false): void {
    renderGeneration += 1;
    if (!keepPendingStreaming) pendingStreamingInput = null;
    parsing?.abort(); parsing = null;
    stopVirtualDocument?.(); stopVirtualDocument = null;
    unmountAllPreviews();
    if (documentRegion) { void unmount(documentRegion); documentRegion = null; }
  }

  function renderLargeDocument(target: HTMLElement, document: ParsedMarkdown, presentation: ReadOnlyRenderInput): void {
    const root = globalThis.document.createElement("div");
    root.className = "markdown markdown-block";
    const groups: { element: HTMLElement; nodes: MarkdownTreeNode[]; mounted: boolean; start: number; end: number }[] = [];
    let blockIndex = 0;
    const stops: (() => void)[] = [];
    let pending: MarkdownTreeNode[] = []; let weight = 0;
    const admit = () => {
      if (!pending.length) return;
      const nodes = pending; const size = weight; pending = []; weight = 0;
      const element = globalThis.document.createElement("div");
      element.dataset.markdownWindow = "";
      element.style.minHeight = `${Math.max(24, Math.ceil(size / 100) * 20)}px`;
      root.appendChild(element);
      const group = { element, nodes, mounted: false, start: blockIndex, end: blockIndex + nodes.length }; groups.push(group);
      blockIndex += nodes.length;
    };
    for (const node of document.children) {
      const size = markdownWeight(node);
      if (weight && weight + size > MARKDOWN_GROUP_WEIGHT) admit();
      pending.push(node); weight += size;
    }
    admit();
    // Attach the complete window tree once before observeVisibleContent reads geometry,
    // avoiding one forced synchronous layout per window.
    target.appendChild(root);
    for (const group of groups) {
      const { element, nodes } = group;
      stops.push(registerMarkdownCopyRange(element, () => group.mounted ? null : nodes.map(markdownText).join("")));
      stops.push(observeVisibleContent(element, visible => {
        if (group.mounted === visible || destroyed) return;
        group.mounted = visible;
        if (visible) {
          const rendered = renderParsedMarkdown({ children: nodes, definitions: document.definitions }, options.presentation?.mapText, group.start, { fileReferences: presentsCodeBlocks(host) });
          if (presentsAgentText(host)) presentAgentText(rendered);
          mountRenderedPreviews(rendered, presentation.depth, presentation.visited, presentation.baseHref);
          if (!element.hasAttribute("data-visible-content-restoring")) element.style.minHeight = "";
          element.replaceChildren(rendered);
          options.presentation?.prune();
        } else {
          unmountPreviewsIn(element);
          element.replaceChildren();
          options.presentation?.prune();
        }
      }));
    }
    options.presentation?.setGroups(groups);
    stopVirtualDocument = () => {
      stops.forEach(stop => stop());
      groups.length = 0;
    };
  }

  /** Draws only the blocks of a streamed reply that can still change. False if the text needs a whole paint. */
  function repaintStreaming(input: ReadOnlyRenderInput): boolean {
    if (options.presentation || !presentsAgentText(host) || host.closest(STREAMING_ROW_SELECTOR) === null || !input.source.trim() || rendersInWindows(input.source)) return false;
    // A definition can change a reference in any block before it.
    const hasDefinition = input.source.includes("]:");
    const kept = finishedBlocks !== null && !hasDefinition && input.source.startsWith(finishedBlocks.source)
      && sameReadOnlyInput(lastReadOnlyInput, { ...input, source: lastReadOnlyInput?.source ?? "" }) ? finishedBlocks : null;
    const { source: keptSource, presentedLength, nodeCount } = kept ?? { source: "", presentedLength: 0, nodeCount: 0 };
    const tail = input.source.slice(keptSource.length);
    const presented = presentedSource(host, tail);
    if (!presented.trim() || presentedLength + presented.length >= MARKDOWN_WORKER_THRESHOLD) return false;
    const document = parseMarkdown(presented);
    const rendered = renderParsedMarkdown(document, undefined, 0, { fileReferences: true });
    const oneNodeEach = rendered.childNodes.length === document.children.length;
    presentAgentText(rendered);
    let root = kept && directMarkdownBlock(host);
    if (root) {
      while (root.childNodes.length > nodeCount) {
        unmountPreviewsIn(root.lastChild!);
        root.lastChild!.remove();
      }
      const keptBlocks = new Set(codeBlocks.keys());
      mountRenderedPreviews(rendered, input.depth, input.visited, input.baseHref);
      root.append(...rendered.childNodes);
      for (const [frame, block] of codeBlocks) if (!keptBlocks.has(frame)) block.placeColours();
    } else {
      if (kept) return false;
      cancelReadOnlyWork();
      mountRenderedPreviews(rendered, input.depth, input.visited, input.baseHref);
      root = rendered;
      root.classList.add("markdown-block");
      host.replaceChildren(root);
    }
    resetVisibleContentHeight(host);
    finishedBlocks = kept;
    if (hasDefinition || !oneNodeEach) return true;
    const end = lastBlockBoundary(tail);
    if (end === 0) return true;
    const finished = prepareAgentText(tail.slice(0, end));
    const next = presented.startsWith(finished)
      ? document.children.findIndex(node => node.type === "element" && node.position?.start.offset === finished.length) : -1;
    if (next > 0) finishedBlocks = {
      source: input.source.slice(0, keptSource.length + end),
      presentedLength: presentedLength + finished.length,
      nodeCount: nodeCount + next
    };
    return true;
  }

  function updateReadOnly(input: ReadOnlyRenderInput): void {
    if (repaintStreaming(input)) { pendingStreamingInput = null; rendered(); return; }
    finishedBlocks = null;
    const agentText = presentsAgentText(host);
    const streaming = host.closest(STREAMING_ROW_SELECTOR) !== null;
    const rawWindowed = agentText && rendersInWindows(input.source);
    if (rawWindowed && streaming && parsing !== null) {
      pendingStreamingInput = input;
      return;
    }
    pendingStreamingInput = null;
    const next = rawWindowed ? input : { ...input, source: presentedSource(host, input.source) };
    rendering = true;
    options.presentation?.begin();
    if (!rawWindowed && !rendersInWindows(next.source)) {
      cancelReadOnlyWork();
      resetVisibleContentHeight(host);
      repaint(next.source, next);
      rendered();
      return;
    }
    const painted = Boolean(host.querySelector(".markdown-block"));
    renderGeneration += 1;
    parsing?.abort();
    if (!painted) {
      cancelReadOnlyWork();
      disconnectObserver(); host.replaceChildren();
      documentRegion = mount(ManagedMarkdownRegion, { target: host });
    }
    const controller = new AbortController(); parsing = controller;
    let generation = renderGeneration;
    function reveal(render: (target: HTMLElement) => void): void {
      if (painted) {
        holdVisibleContentHeight(host);
        cancelReadOnlyWork(true);
        generation = renderGeneration;
        disconnectObserver(); host.replaceChildren();
        documentRegion = mount(ManagedMarkdownRegion, { target: host });
      }
      documentRegion?.reveal((target: HTMLElement) => {
        if (destroyed || generation !== renderGeneration) return;
        render(target);
        rendered();
        const queued = pendingStreamingInput;
        pendingStreamingInput = null;
        if (queued && !destroyed) updateReadOnly(queued);
      });
    }
    const workerOptions = rawWindowed ? { agentText: true, streaming } : undefined;
    parseMarkdownInWorker(next.source, controller.signal, workerOptions).then(document => {
      if (destroyed || controller.signal.aborted || generation !== renderGeneration) return;
      parsing = null;
      reveal(target => {
        renderLargeDocument(target, document, next);
      });
    }).catch(error => {
      if (destroyed || controller.signal.aborted || generation !== renderGeneration) return;
      parsing = null;
      options.presentation?.failed();
      const message = globalThis.document.createElement("div");
      message.className = "quiet-line";
      message.dataset.visibleContentFailed = "";
      message.textContent = error instanceof Error ? error.message : "Text could not load.";
      if (painted) { host.appendChild(message); rendered(); }
      else reveal(target => target.appendChild(message));
    });
  }

  const onEditableInput = (): void => {
    if (!destroyed) dirtySincePaint = true;
  };

  if (mode === "editable") host.addEventListener("input", onEditableInput);

  function normalizeSource(source: unknown): string {
    return source === null || source === undefined ? "" : String(source);
  }

  function setEmptyState(raw: string): void {
    if (raw.trim()) host.removeAttribute("data-empty");
    else host.setAttribute("data-empty", "true");
  }

  function holdsNothing(): boolean {
    return !(host.textContent ?? "").replaceAll(EDITABLE_CARET_GUARD, "").trim()
      && host.querySelector("img, hr, input, [data-markdown-atomic-slot], [data-outside-picture]") === null;
  }

  function caretGuard(position: "before" | "after"): HTMLSpanElement {
    const guard = document.createElement("span");
    guard.dataset.markdownCaretGuard = position;
    guard.textContent = EDITABLE_CARET_GUARD;
    return guard;
  }

  /** One thing in the text for the caret. It is saved as the source that it stands for. */
  function atomicSlot(sourceToken: string | null, referenceIdentifier: string | null, ...content: Node[]): HTMLSpanElement {
    const slot = document.createElement("span");
    slot.contentEditable = "false";
    slot.dataset.markdownAtomicSlot = "true";
    if (sourceToken) slot.dataset.markdownSourceToken = sourceToken;
    if (referenceIdentifier) slot.dataset.markdownReferenceIdentifier = referenceIdentifier;
    slot.append(...content);
    return slot;
  }

  function unmountPreview(preview: MountedPreview): void {
    if (preview.unmounted) return;
    preview.unmounted = true;
    previews.delete(preview.slot);
    preview.stopCopy?.();
    void unmount(preview.component);
  }

  function unmountAllPreviews(): void {
    for (const preview of [...previews.values()]) unmountPreview(preview);
    for (const stop of imageObservers.values()) stop();
    imageObservers.clear();
    for (const block of codeBlocks.values()) block.stop();
    codeBlocks.clear();
  }

  function unmountPreviewsIn(element: Node): void {
    for (const preview of [...previews.values()]) {
      if (element.contains(preview.slot)) unmountPreview(preview);
    }
    for (const [image, stop] of imageObservers) {
      if (element.contains(image)) { stop(); imageObservers.delete(image); }
    }
    for (const [frame, block] of codeBlocks) {
      if (element.contains(frame)) { block.stop(); codeBlocks.delete(frame); }
    }
  }

  function reconcileRemovedPreviews(): void {
    for (const [image, stop] of imageObservers) {
      if (!host.contains(image)) { stop(); imageObservers.delete(image); }
    }
    for (const preview of [...previews.values()]) {
      if (!host.contains(preview.slot)) unmountPreview(preview);
    }
  }

  function connectEditableObserver(): void {
    if (mode !== "editable" || (previews.size === 0 && imageObservers.size === 0) || destroyed) return;
    if (observer === null) {
      observer = new MutationObserver(() => reconcileRemovedPreviews());
    }
    observer.observe(host, { childList: true, subtree: true });
    observerConnected = true;
  }

  function disconnectObserver(): void {
    if (observer === null || !observerConnected) return;
    observer.disconnect();
    observerConnected = false;
  }

  function mountRenderedPreviews(
    root: HTMLElement,
    depth: number,
    visited: readonly string[],
    baseHref?: string
  ): void {
    if (mode === "read-only") {
      for (const code of root.querySelectorAll<HTMLElement>("pre")) {
        const chart = markdownChartForElement(code);
        if (!chart) continue;
        const slot = document.createElement("div");
        slot.className = "chat-chart-slot";
        code.replaceWith(slot);
        const stopCopy = registerMarkdownCopyRange(slot, () => chart.source + "\n\n");
        previews.set(slot, {
          slot, stopCopy, unmounted: false,
          component: mount(ChatChart, {
            target: slot,
            props: { block: chart.block, identity: `chat-${++nextChartIdentity}` }
          })
        });
      }
      if (presentsCodeBlocks(host)) for (const pre of Array.from(root.querySelectorAll<HTMLElement>("pre"))) {
        const block = presentCodeBlock(pre);
        codeBlocks.set(block.frame, block);
      }
    }
    const chatMedia = mode === "read-only" && presentsCodeBlocks(host);
    for (const renderedTarget of Array.from(root.querySelectorAll("a[href], img[src]"))) {
      if (!root.contains(renderedTarget)) continue;
      const isImage = renderedTarget.tagName === "IMG";
      const href = renderedTarget.getAttribute(isImage ? "src" : "href");
      if (!href) continue;
      const sourceToken = renderedTarget.getAttribute("data-markdown-source-token");
      const referenceIdentifier = renderedTarget.getAttribute(
        "data-markdown-reference-identifier"
      );
      const label = isImage
        ? renderedTarget.getAttribute("alt") || href
        : renderedTarget.textContent || href;
      if (isImage && options.standsApart?.(href)) {
        if (withinLink(renderedTarget, root)) { renderedTarget.replaceWith(label); continue; }
        const link = document.createElement("a");
        link.href = href;
        link.textContent = renderedTarget.getAttribute("alt")?.trim() || "Picture";
        renderedTarget.replaceWith(caretGuard("before"), atomicSlot(sourceToken, referenceIdentifier, link), caretGuard("after"));
        continue;
      }
      const resolvedHref = resolveMarkdownHref(href, baseHref);
      if (!isImage && resolvedHref !== href) renderedTarget.setAttribute("href", resolvedHref);
      const target = targetFromHref(resolvedHref, label);
      if (baseHref && !isImage && isManagedFile(target)
        && resolvePreview(target).kind === "download") {
        renderedTarget.setAttribute("href", previewHashHref(target));
        continue;
      }
      let mediaSize: MediaSize | null = null;
      if (target.kind === "conversation-file" && presentsCodeBlocks(host)) {
        const path = new URL(target.href, window.location.href).pathname;
        const media = options.linkedMedia?.()?.[path];
        target.mediaKind = media?.kind ?? null;
        if (media) mediaSize = mediaSizeOf(media);
      }
      const live = isImage && !chatMedia && LIVE_PAGE_ADDRESS.test(href);
      const resolved = resolvePreview(target);
      const staysLink = options.linksStay ? resolved.kind !== "audio" : (options.mediaLinksStay || options.standsApart) && (resolved.kind === "image" || resolved.kind === "video");
      if (staysLink && !isImage && target.kind !== "external-link") {
        renderedTarget.setAttribute("href", resolved.previewHref ?? resolved.href);
        continue;
      }
      const claimed = isImage
        ? !withinLink(renderedTarget, root) && resolved.kind !== "external" && !(chatMedia && resolved.kind === "video" && target.kind !== "conversation-file")
        : target.kind !== "external-link";
      if (!claimed) {
        if (renderedTarget instanceof HTMLImageElement) {
          const image = renderedTarget;
          image.removeAttribute("src"); image.loading = "eager";
          image.classList.add("text-picture");
          image.style.cssText = pictureBoxStyle(mediaSize);
          const measure = () => { image.style.cssText = pictureBoxStyle(mediaSizeOf({ width: image.naturalWidth, height: image.naturalHeight })); };
          image.addEventListener("load", measure);
          if (mode === "read-only" && !withinLink(image, root)) {
            image.classList.add("opens");
            image.tabIndex = 0;
            image.setAttribute("role", "button");
            const open = () => openMediaViewer([{ href: resolvedHref, label, kind: "image", downloadName: label }], 0, image);
            image.addEventListener("click", open);
            image.addEventListener("keydown", event => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              open();
            });
          }
          const stop = observeVisibleContent(image, visible => {
            if (visible) image.src = resolvedHref;
            else image.removeAttribute("src");
          });
          imageObservers.set(image, () => { stop(); image.removeAttribute("src"); });
        }
        continue;
      }
      const slot = mode === "editable" ? atomicSlot(sourceToken, referenceIdentifier) : document.createElement("span");
      slot.className = "file-preview-slot";
      const previewKind = resolved.kind;
      if (previewKind === "image" || previewKind === "video") slot.dataset.mediaSlot = "";
      if (mode === "editable") {
        renderedTarget.replaceWith(caretGuard("before"), slot, caretGuard("after"));
      } else {
        renderedTarget.replaceWith(slot);
      }
      const preview: MountedPreview = {
        slot,
        component: live
          ? mount(LivePage, { target: slot, props: { address: href, name: renderedTarget.getAttribute("alt") ?? "" } })
          : mount(FilePreview, {
          target: slot,
          props: { target, depth, visited: [...visited], mediaSize,
            chatMedia,
            linkText: label !== href ? label : undefined }
        }),
        unmounted: false
      };
      previews.set(slot, preview);
    }
    if (mode === "read-only") groupAdjacentMedia(root);
  }

  function repaint(
    source: string,
    presentation: {
      emptyText: string;
      depth: number;
      visited: readonly string[];
      baseHref?: string;
    } | null
  ): void {
    disconnectObserver();
    unmountAllPreviews();
    host.replaceChildren();

    if (!source.trim()) {
      if (mode === "read-only") {
        const empty = document.createElement("div");
        empty.className = "quiet-line";
        empty.textContent = presentation?.emptyText || "";
        host.appendChild(empty);
      } else {
        setEmptyState(source);
      }
      return;
    }

    const rendered = renderMarkdownToElement(source, options.presentation?.mapText, { fileReferences: mode === "read-only" && presentsCodeBlocks(host) });
    rendered.classList.add("markdown-block");
    if (mode === "read-only" && presentsAgentText(host)) presentAgentText(rendered);
    mountRenderedPreviews(
      rendered,
      presentation?.depth || 0,
      presentation?.visited || [],
      presentation?.baseHref
    );
    host.appendChild(rendered);
    options.presentation?.setGroups([{ element: host, start: 0, end: rendered.childNodes.length }]);
    options.presentation?.prune();

    if (mode === "editable") {
      setEmptyState(source);
      connectEditableObserver();
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    cancelReadOnlyWork();
    options.presentation?.begin();
    if (mode === "editable") host.removeEventListener("input", onEditableInput);
    disconnectObserver();
    observer = null;
    unmountAllPreviews();
    finishedBlocks = null;
    lastReadOnlyInput = null;
    lastPaintedSource = SOURCE_UNSET;
    dirtySincePaint = false;
  }

  if (mode === "read-only") {
    return {
      mode,
      update(input: ReadOnlyManagedMarkdownInput): void {
        if (destroyed) return;
        const next: ReadOnlyRenderInput = {
          source: normalizeSource(input.source),
          emptyText: input.emptyText,
          depth: input.depth,
          baseHref: input.baseHref,
          visited: [...input.visited]
        };
        if (sameReadOnlyInput(lastReadOnlyInput, next)) { if (!rendering) rendered(); return; }
        updateReadOnly(next);
        lastReadOnlyInput = next;
      },
      destroy
    };
  }

  return {
    mode,
    update(source: unknown): void {
      if (destroyed) return;
      const normalized = normalizeSource(source);
      if (!dirtySincePaint && lastPaintedSource === normalized) return;
      repaint(normalized, null);
      lastPaintedSource = normalized;
      dirtySincePaint = false;
    },
    hasChanges(): boolean {
      return !destroyed && dirtySincePaint;
    },
    read(): string {
      if (destroyed) return "";
      const markdownBlock = directMarkdownBlock(host);
      // A list, a heading or a quote with no words left is empty, and its sign is not text.
      const raw = holdsNothing() ? "" : serializeMarkdownDomToSource(markdownBlock || host);
      setEmptyState(raw);
      return raw;
    },
    refreshEmptyState(): void {
      if (destroyed) return;
      const markdownBlock = directMarkdownBlock(host);
      setEmptyState(serializeMarkdownDomToSource(markdownBlock || host));
    },
    destroy
  };
}

function sameReadOnlyInput(
  previous: ReadOnlyRenderInput | null,
  next: ReadOnlyRenderInput
): boolean {
  return (
    previous !== null &&
    previous.source === next.source &&
    previous.emptyText === next.emptyText &&
    previous.depth === next.depth &&
    previous.baseHref === next.baseHref &&
    previous.visited.length === next.visited.length &&
    previous.visited.every((value, index) => value === next.visited[index])
  );
}

function groupAdjacentMedia(root: HTMLElement): void {
  const isMedia = (node: Node | null): node is HTMLElement =>
    node instanceof HTMLElement && node.dataset.mediaSlot !== undefined;
  const isGap = (node: Node | null) =>
    node !== null && ((node.nodeType === Node.TEXT_NODE && !node.textContent?.trim())
      || (node instanceof HTMLElement && node.tagName === "BR"));
  for (const first of Array.from(root.querySelectorAll<HTMLElement>("[data-media-slot]"))) {
    if (first.parentElement?.classList.contains("file-preview-row")) continue;
    let last: HTMLElement = first;
    let count = 1;
    for (let next = first.nextSibling; next && (isGap(next) || isMedia(next)); next = next.nextSibling) {
      if (isMedia(next)) { last = next; count += 1; }
    }
    if (count < 2) continue;
    const row = document.createElement("span");
    row.className = "file-preview-row";
    first.before(row);
    for (let node: Node | null = first; node; ) {
      const following: Node | null = node === last ? null : node.nextSibling;
      row.appendChild(node);
      node = following;
    }
  }
}

function withinLink(element: Element, root: HTMLElement): boolean {
  let node: Node | null = element.parentNode;
  while (node && node !== root) {
    if (node instanceof HTMLElement && node.tagName === "A") return true;
    node = node.parentNode;
  }
  return false;
}

function directMarkdownBlock(host: HTMLElement): HTMLElement | null {
  const meaningful = Array.from(host.childNodes).filter((node) => {
    if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent);
    return node.nodeType === Node.ELEMENT_NODE;
  });
  if (meaningful.length !== 1) return null;
  const only = meaningful[0];
  if (!(only instanceof HTMLElement)) return null;
  return only.classList.contains("markdown-block") ? only : null;
}

function markdownWeight(node: MarkdownTreeNode): number {
  return 40 + (node.value?.length || 0) + (node.children || []).reduce((sum, child) => sum + markdownWeight(child), 0);
}
function markdownText(node: MarkdownTreeNode): string {
  if (node.chart) return node.chart.source + "\n\n";
  if (node.type === "text") return node.value || "";
  if (node.tagName === "br") return "\n";
  if (node.tagName === "img") return String(node.properties?.alt || "");
  const text = (node.children || []).map(markdownText).join("");
  if (node.tagName === "td" || node.tagName === "th") return text + "\t";
  return /^(p|h[1-6]|li|pre|tr|blockquote)$/.test(node.tagName || "") ? text + "\n" : text;
}
