<script lang="ts">
  import type { RegisterMarkdownPresentation } from "../lib/markdown/presentationContracts";
  import { createMarkdownPresentation, type MarkdownPresentationController } from "../lib/markdown/textLocation";
  import { messageMedia, type MessageMedia } from "../lib/chatMediaPreview";
  import { getContext, onDestroy, untrack } from "svelte";
  import { observeVisibleContent, resetVisibleContentHeight } from "../lib/visibleContent";
  import {
    createManagedMarkdownSurface,
    rendersInWindows,
    type ReadOnlyManagedMarkdownSurface
  } from "../lib/managedMarkdown";

  let {
    text = "",
    quiet = "(none)",
    depth = 0,
    visited = [],
    baseHref,
    message = false,
    mediaLinksStay = false,
    registerPresentation
  }: {
    text?: unknown;
    quiet?: string;
    depth?: number;
    visited?: string[];
    baseHref?: string;
    /** The words of a message: a file or picture link in them stays a link. */
    message?: boolean;
    /** A link to a picture or a film stays a link. */
    mediaLinksStay?: boolean;
    registerPresentation?: RegisterMarkdownPresentation;
  } = $props();
  const linkedMedia = getContext<MessageMedia | undefined>(messageMedia);
  let host = $state<HTMLDivElement | null>(null);
  let surface: ReadOnlyManagedMarkdownSurface | null = null;
  let presentation = $state.raw<MarkdownPresentationController | null>(null);
  let active = $state(false);
  let pendingPresentation: object | null = null;
  function announce(target: HTMLElement, phase: 'before' | 'after', token: object): void {
    untrack(() => target.dispatchEvent(new CustomEvent('conversation-text-presentation', {bubbles:true,
      detail:{token,phase}})));
  }
  const large = $derived(typeof text === "string" && rendersInWindows(text));

  const needsPresentation = $derived(registerPresentation !== undefined);

  // Callback replacements change registry ownership, not the piece presentation.
  $effect(() => {
    if (!host || !needsPresentation) return;
    surface?.destroy(); surface = null;
    const controller = createMarkdownPresentation(host);
    presentation = controller;
    return () => {
      surface?.destroy(); surface = null;
      controller.destroy();
      if (presentation === controller) presentation = null;
    };
  });

  $effect(() => {
    const controller = presentation;
    const register = registerPresentation;
    const target = host;
    if (!target || !controller || !register) return;
    return untrack(() => register(target, controller.presentation));
  });

  $effect(() => {
    const source = text == null ? "" : String(text);
    const controller = presentation;
    untrack(() => controller?.updateSource(source));
    if (host) resetVisibleContentHeight(host);
  });

  $effect(() => {
    if (!host) return;
    if (!large) { active = true; return; }
    // A small document already owns a painted surface. Adopt that view into
    // the bounded policy without destroying it before a larger refresh parses.
    return observeVisibleContent(host, visible => {
      active = visible;
    }, { initiallyMounted: surface !== null });
  });

  $effect(() => {
    if (!host) return;
    if (!active) {
      surface?.destroy(); surface = null; host.replaceChildren(); host.removeAttribute("data-markdown-rendering"); return;
    }
    const target = host;
    target.setAttribute("data-markdown-rendering", "");
    if (target.closest('[data-conversation-row="streaming"], [data-conversation-row="agent_message"]')) {
      if (pendingPresentation) announce(target, 'after', pendingPresentation);
      pendingPresentation = {};
      announce(target, 'before', pendingPresentation);
    }
    surface ??= createManagedMarkdownSurface(target, { mode: "read-only", linkedMedia, linksStay: message, mediaLinksStay, presentation: presentation ?? undefined, onRendered: () => {
      target.removeAttribute("data-markdown-rendering");
      if (pendingPresentation) announce(target, 'after', pendingPresentation);
      pendingPresentation = null;
    } });
    const input = { source: text, emptyText: quiet, depth, visited, baseHref };
    untrack(() => surface?.update(input));
  });

  // Keep onDestroy behind the window check, because registering it stopped this component being
  // server-rendered.
  if (typeof window !== "undefined") {
    onDestroy(() => {
      surface?.destroy();
      surface = null;
    });
  }
</script>

<div class="markdown-host" class:markdown-host--large={large} bind:this={host}></div>

<style>
  .markdown-host--large { display: block !important; }
  .markdown-host {
    display: contents;
  }
</style>
