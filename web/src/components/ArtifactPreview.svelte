<script lang="ts">
  import { visit } from "../lib/pageMove/visit";
  import FileBar from "../components/FileBar.svelte";
  import { showViewer } from "../lib/capture/preview.svelte";
  import type { Snippet } from "svelte";
  import { artifactForPressOnThePage, type RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import { targetFromHref, isManagedFile, previewHashHref, resolvePreview, targetFromPreviewHref, type ViewerTarget } from "../lib/filePreview";
  import { appPageHash, appPreview, regularStaffOrigin } from "../lib/appPreview";
  import { parseShellDestination } from "../lib/shellDestination";
  import { connectDesktopPreview } from "../lib/desktopPreview";
  import { isDesktopWindow, toggleStageSidebar, wideLayout } from "../lib/stage/frame.svelte";
  import { untrack } from "svelte";
  import {
    viewerFades,
    watchFileReady,
    VIEWER_OPEN_WAIT_MS,
    VIEWER_SWITCH_WAIT_MS,
    frameBack,
    frameForward,
    hearFileLinks,
    framePageLabel,
    isEditableTarget,
    viewerKeyAction,
    watchArtifactFrame,
    EMPTY_FRAME_STATE,
    type FrameState
  } from "../lib/artifactViewer.svelte";
  import ManagedHtmlDocument from "./ManagedHtmlDocument.svelte";
  import FileDocument from "./FileDocument.svelte";
  import { openPage, type OpenPage } from "../lib/proposalCard/openPages.svelte";
  import type { FramePage } from "../lib/framePage";
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import { conversationOf, fileOwner, type AnsweredMessage } from "../lib/sendAnswers";
  import { watchFileAnswers } from "../lib/htmlAnswersKept.svelte";
  import { sendCardKey } from "../lib/keyboard/pageBox";
  import PageReply from "./PageReply.svelte";
  import { offerAnswers } from "../lib/replyAnswers.svelte";

  let {
    target,
    reloadSignal = 0,
    registerArtifactFrame,
    element = $bindable(),
    history,
    onRefresh,
    onClose,
    bar,
    answersTo,
    answersMessage,
    revealed = true,
    onReveal
  }: {
    target: ViewerTarget;
    reloadSignal?: number;
    registerArtifactFrame?: RegisterManagedArtifactFrame;
    element?: HTMLElement | null;
    history?: { canGoBack: boolean; canGoForward: boolean; back(): void; forward(): void; follow(file: ViewerTarget): void };
    onRefresh: () => void;
    onClose: () => void;
    bar?: Snippet;
    /** Where the answers in a page go: with a proposal, named by its scope, or to an agent. Without
     *  one they go to the agent that owns the file. Empty while the proposal still loads. */
    answersTo?: string | SendOwner | null;
    /** The message that opened the file. Its answers end it. */
    answersMessage?: AnsweredMessage;
    revealed?: boolean;
    /** The file is ready or, for an HTML page, asked for, or the viewer has waited long enough: bring it on screen. */
    onReveal?: () => void;
  } = $props();
  let resolved = $derived(target.kind === "app-preview"
    ? { href: target.href, label: "App preview", kind: "html" }
    : target.kind === "live-page" ? { href: previewHashHref(target), label: target.name, kind: "html" } : resolvePreview(target));
  /** The page stands in a proposal, on a page or in a chat, and shows over the viewer. */
  const live = $derived(openPage(target));
  // Without its place, a page that has no file is gone.
  $effect(() => { if (target.kind === "live-page" && !live) untrack(onClose); });
  const desktop = isDesktopWindow();

  let containedHref = $state<string | null>(null);
  let frame = $state<HTMLIFrameElement | null>(null);
  let remote: ReturnType<typeof connectDesktopPreview> | null = null;
  /** In the desktop app, the preview's own server says when the app in a frame is there. Each
   *  frame hears its own, so the open one stays as it is while the next one loads. */
  const previewReports = new WeakMap<HTMLIFrameElement, (page: FramePage) => void>();
  function watchPreviewPage(element: HTMLIFrameElement, report: (page: FramePage) => void): () => void {
    previewReports.set(element, report);
    return () => { previewReports.delete(element); };
  }
  let frameState = $state<FrameState>(EMPTY_FRAME_STATE);
  const answersGo = $derived(answersTo ?? fileOwner(target));
  const answersScope = $derived(typeof answersGo === "string" ? answersGo : answersGo ? `send:${answersGo.kind}:${answersGo.id}` : "");
  /** The open page has a form that wants answers. */
  let answersPage = $state<string | null>(null);
  const destination = $derived(answersPage && answersGo && typeof answersGo !== "string" && !answersMessage ? conversationOf(answersGo) : null);
  $effect(() => {
    if (answersMessage && answersPage && answersGo && typeof answersGo !== "string")
      offerAnswers({ ...answersMessage, scope:answersScope, page:answersPage });
  });
  let answersWatch: ReturnType<typeof watchFileAnswers> | null = null;
  $effect(() => { if (answersScope) untrack(() => answersWatch?.placed()); });
  // A new artifact is a new frame. The host can hand over a new object for the same file.
  $effect(() => {
    resolved.href;
    frameState = EMPTY_FRAME_STATE;
    containedHref = null;
  });

  let canGoBack = $derived(containedHref !== null || frameState.canGoBack || Boolean(history?.canGoBack));
  let canGoForward = $derived(frameState.canGoForward || Boolean(history?.canGoForward));
  // The viewer cannot read a sealed page, but such a page also cannot leave.
  const downloadFile = $derived.by(() => {
    if (target.kind === "app-preview") return null;
    if (live) return { ...resolved, kind: "html", source: live.source?.() };
    const current = frameState.url;
    if (current && !frameState.outside) {
      const shown = targetFromHref(current.pathname);
      if (isManagedFile(shown)) return resolvePreview(shown);
    }
    return resolved;
  });
  let page = $derived(frameState.outside && target.kind !== "conversation-file" ? "outside page"
    : framePageLabel(new URL(resolved.href, window.location.href), frameState.url));

  function back(): void {
    if (remote && frameState.canGoBack) remote.move("back");
    else if (frame && frameState.canGoBack) frameBack(frame, frameState);
    else if (containedHref) containedHref = null;
    else history?.back();
  }
  function forward(): void {
    if (remote && frameState.canGoForward) remote.move("forward");
    else if (frame && frameState.canGoForward) frameForward(frame);
    else history?.forward();
  }
  /**
   * A cross-origin frame's address is unreadable to the viewer, so it opens the last address it
   * could read.
   */
  function openOutside(): void {
    const address = (frameState.url ?? frameState.lastKnownUrl)?.href ?? new URL(resolved.href, window.location.href).href;
    window.open(address, "_blank", "noopener");
  }

  /** A link to a page of the app, pressed inside the artifact. */
  function openInApp(url: URL): void {
    const hash = appPageHash(url, window.location, regularStaffOrigin()) || "#/";
    const file = targetFromPreviewHref(hash);
    if (file && history) history.follow(file);
    // A link to the page under the viewer moves nothing, so the viewer only goes away.
    else if (parseShellDestination(hash).hash === window.location.hash) onClose();
    else visit(hash);
  }

  function registerFrame(element: HTMLIFrameElement): () => void {
    const stopShared = registerArtifactFrame?.(element);
    frame = element;
    function changed(state: FrameState) { if (frame === element) frameState = state; }
    const connection = target.kind === "app-preview" && location.protocol === "panels:"
      ? connectDesktopPreview(element, target.href, { changed, page: (page) => previewReports.get(element)?.(page), back, forward, close: onClose, sidebar: toggleStageSidebar })
      : null;
    remote = connection;
    const stopWatching = connection?.destroy ?? watchArtifactFrame(element, {
      desktop,
      changed,
      openPreview(url) {
        if (!wideLayout.current || !history || target.kind === "app-preview") return false;
        const preview = appPreview(url.href, regularStaffOrigin());
        if (!preview) return false;
        history.follow(preview);
        return true;
      },
      link: (action, url) => {
        if (action === "outside") window.open(url.href, "_blank", "noopener");
        // A previewed app's links are its own.
        else if (action === "app" && target.kind !== "app-preview") openInApp(url);
        else element.contentWindow?.location.assign(url.href);
      },
      key: (action, event) => {
        // Escape and the app's ⌘ keys belong to the page under the viewer, which knows whether
        // the conversation is open over it. A key pressed inside the frame never reaches it.
        if (action === "page") sendCardKey(() => window.dispatchEvent(new KeyboardEvent("keydown", {
          key: event.key, code: event.code, repeat: event.repeat, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
          altKey: event.altKey, shiftKey: event.shiftKey, bubbles: true, cancelable: true
        })));
        else if (action === "back") back();
        else forward();
      }
    });
    const watch = target.kind === "app-preview" ? null
      : watchFileAnswers(element, () => answersScope, (page) => { if (frame === element) answersPage = page; });
    answersWatch = watch;
    const stopLinks = target.kind !== "app-preview" && !containedHref
      ? hearFileLinks(element, (hash) => openInApp(new URL(hash, window.location.href)),
        (preview) => openInApp(new URL(preview, window.location.href))) : null;
    return () => {
      stopLinks?.();
      stopWatching();
      stopShared?.();
      watch?.stop();
      if (answersWatch === watch) answersWatch = null;
      if (frame === element) {
        answersPage = null;
        remote = null;
        frame = null;
        frameState = EMPTY_FRAME_STATE;
      }
    };
  }

  type FileBody = { id: number; key: string; target: ViewerTarget; reloadSignal: number; containedHref: string | null; kind: string; first: boolean };
  let nextBodyId = 0;
  let bodyKey = $derived(`${resolved.href}\n${reloadSignal}\n${containedHref ?? ""}`);
  let captureSlot = $state<HTMLElement>();
  $effect(() => {
    bodyKey;
    if (revealed && element && captureSlot) return showViewer({ root: element, slot: captureSlot, bar: !!bar });
  });
  let bodies = $state<FileBody[]>(untrack(() => [{ id: nextBodyId++, key: bodyKey, target, reloadSignal, containedHref: null, kind: resolved.kind, first: true }]));
  $effect(() => {
    const key = bodyKey;
    const next = target;
    untrack(() => {
      const current = bodies.at(-1);
      const kind = containedHref ? "html" : resolved.kind;
      if (current?.key === key) { if (current.target !== next) current.target = next; return; }
      if (current && !viewerFades()) { Object.assign(current, { key, target: next, reloadSignal, containedHref, kind }); return; }
      const body: FileBody = { id: nextBodyId++, key, target: next, reloadSignal, containedHref, kind, first: !current };
      bodies = current ? [...bodies, body] : [body];
    });
  });

  function fileBody(element: HTMLElement, body: FileBody) {
    const content = element.firstElementChild as HTMLElement;
    const fades = viewerFades();
    let arrived = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = (name: string) => getComputedStyle(element).getPropertyValue(name).trim();
    const milliseconds = (value: string) => (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
    function replaceTheOthers(): void {
      if (element.isConnected) bodies = bodies.filter((other) => other.id >= body.id);
    }
    function arrive(): void {
      if (arrived) return;
      arrived = true;
      clearTimeout(timer);
      element.removeAttribute("data-artifact-file-coming");
      if (body.first) { onReveal?.(); return; }
      element.style.removeProperty("opacity");
      if (!fades) { replaceTheOthers(); return; }
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: milliseconds(token("--motion-slow")), easing: token("--motion-ease") })
        .finished.then(replaceTheOthers, () => undefined);
    }
    if (!body.first && fades) element.style.opacity = "0";
    // From its arrival on, a file still on its way shows its own wait (FileWait).
    element.setAttribute("data-artifact-file-coming", "");
    const stopWatching = watchFileReady(content, body.kind, body.first, arrive);
    if (!fades) arrive();
    else if (!arrived) timer = setTimeout(arrive, body.first ? VIEWER_OPEN_WAIT_MS : VIEWER_SWITCH_WAIT_MS);
    return { destroy: () => { clearTimeout(timer); stopWatching(); } };
  }

  function livePage(slot: HTMLElement, page: OpenPage) {
    $effect(() => { if (revealed) untrack(() => page.enter(slot, openInApp)); });
    return { destroy: () => page.leave(slot) };
  }
  /** The page goes back when the viewer starts to leave, before the end of its motion. */
  function giveBack(slot: HTMLElement, page: OpenPage) {
    page.leave(slot);
    return { duration: 0 };
  }

  function containLinks(element: HTMLElement) {
    element.addEventListener("click", containPress);
    return { destroy: () => element.removeEventListener("click", containPress) };
  }

  // Managed links use the host's normal artifact history. A local address that cannot
  // name a managed target still belongs inside the viewer, including a refused path.
  function containPress(event: MouseEvent): void {
    if (event.defaultPrevented || artifactForPressOnThePage(event)) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute("download") || anchor.getAttribute("href")?.startsWith("#")) return;
    const url = new URL(anchor.href);
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    containedHref = url.href;
  }

  function onKeydown(event: KeyboardEvent): void {
    const action = viewerKeyAction(event, isEditableTarget(event.target), desktop);
    if (action !== "back" && action !== "forward") return;
    event.preventDefault();
    if (action === "back") back();
    else forward();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<aside
  class="ticket-artifact"
  data-ticket-artifact
  aria-label={resolved.label}
  tabindex="-1"
  bind:this={element}
  data-artifact-with-bar={bar ? "" : undefined}
  data-artifact-waiting={revealed ? undefined : ""}
  inert={!revealed}
>
  <FileBar file={downloadFile} {onClose}>
    <div class="ticket-artifact-history">
      <button type="button" class="ticket-artifact-step" aria-label="Back" title="Back" disabled={!canGoBack}
        data-ticket-artifact-back onclick={back}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
      </button>
      <button type="button" class="ticket-artifact-step" aria-label="Forward" title="Forward" disabled={!canGoForward}
        data-ticket-artifact-forward onclick={forward}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>
      </button>
    </div>
    <span class="ticket-artifact-name" data-ticket-artifact-page>
      <span class="ticket-artifact-opened">{resolved.label}</span>{#if page}<span class="ticket-artifact-separator" aria-hidden="true">{" › "}</span><span class="ticket-artifact-page">{page}</span>{/if}
    </span>
    {#snippet actions()}
      {#if resolved.kind === "html"}
        <button type="button" class="ticket-artifact-action" data-ticket-artifact-refresh onclick={() => (live ? live.refresh() : onRefresh())}>Refresh</button>
      {/if}
      {#if target.kind !== "live-page"}<button type="button" class="ticket-artifact-action" data-ticket-artifact-outside onclick={openOutside}>Open outside</button>{/if}
    {/snippet}
  </FileBar>
  <div class="ticket-artifact-body">
    <div class="ticket-artifact-slot" bind:this={captureSlot} use:containLinks>
      {#each bodies as body, index (body.id)}
        {@const page = body.containedHref ? undefined : openPage(body.target)}
        <div class="ticket-artifact-file" data-artifact-file use:fileBody={body}
          data-artifact-file-leaving={index < bodies.length - 1 ? "" : undefined} inert={index < bodies.length - 1}>
          <div class="ticket-artifact-file-content">
            {#if page}
              {#key page}<div class="live-page-slot sp-card" data-file-preview-html data-file-ready use:livePage={page} out:giveBack|global={page}></div>{/key}
            {:else if body.target.kind === "live-page"}
              <!-- It closes. -->
            {:else if body.target.kind === "app-preview"}
              {#key body.key}
                <ManagedHtmlDocument href={location.protocol === "panels:" ? new URL("/?desktop-preview", body.target.href).href : body.target.href}
                  label="App preview" watchPage={location.protocol === "panels:" ? watchPreviewPage : undefined} registerArtifactFrame={registerFrame} />
              {/key}
            {:else if body.containedHref}
              <ManagedHtmlDocument href={body.containedHref} label="Linked page" registerArtifactFrame={registerFrame} />
            {:else}
              <FileDocument retainWhileSelected target={body.target} reloadSignal={body.reloadSignal} registerArtifactFrame={registerFrame} />
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>
  {#if live?.bar && !answersMessage}{@render live.bar()}{/if}
  {#if destination && answersPage && answersGo && typeof answersGo !== "string"}
    {#await destination then conversationId}
      {#key answersScope + conversationId}<PageReply owner={answersGo} {conversationId} file={{scope:answersScope,page:answersPage}} />{/key}
    {:catch}<p>Cannot open the reply. Refresh the page to try again.</p>{/await}
  {/if}
  {#if bar}
    <div class="ticket-artifact-footer" data-artifact-bar>
      <div class="ticket-artifact-footer-column">{@render bar()}</div>
    </div>
  {/if}
</aside>

<style>
  .live-page-slot { flex:1; min-height:0; gap:0; }
</style>
