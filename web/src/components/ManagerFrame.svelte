<script lang="ts">
  import { conversationDock } from "../lib/conversation/layout/dock";
  import { setContext, type Snippet } from "svelte";
  import { BUTTON_HOLDER, type ButtonHolder } from "../lib/actionButtons/holder";
  import type { HTMLAttributes } from "svelte/elements";
  import ArtifactPreview from "./ArtifactPreview.svelte";
  import { createConversationDismissal } from "../lib/conversation/dismissal";
  import { createArtifactOnThePage } from "../lib/artifactOnThePage.svelte";
  import type { ViewerTarget } from "../lib/filePreview";
  import type { SendOwner } from "../lib/conversation/ownerSend";
  import type { ConversationState } from "../lib/conversation/conversationState";

  let {
    conversationState = $bindable("rest"),
    children,
    conversation,
    openedFile = null,
    onOpenFile,
    owner,
    pressable = true,
    class: className = "",
    ...attributes
  }: HTMLAttributes<HTMLDivElement> & {
    conversationState?: ConversationState;
    children: Snippet;
    conversation: Snippet;
    openedFile?: ViewerTarget | null;
    onOpenFile?: (file: ViewerTarget | null) => void;
    /** The agent of the conversation. */
    owner?: SendOwner;
    /** The buttons on the page can be pressed. */
    pressable?: boolean;
  } = $props();

  // The buttons on the page belong to this agent, and a message from one shows in its chat.
  setContext<ButtonHolder>(BUTTON_HOLDER, {
    get path() { return `/api/managers/${encodeURIComponent(owner?.id ?? "")}`; },
    get pressable() { return owner !== undefined && pressable; },
    openChat: () => { conversationState = "opened"; }
  });

  const dismissal = createConversationDismissal(() => { conversationState = "rest"; });
  const dismissOutsideConversation = dismissal.surface;

  let heldFile = $state<ViewerTarget | null>(null);
  let paneRoot = $state<HTMLElement | null>(null);
  const artifact = createArtifactOnThePage({
    shown: () => (onOpenFile ? openedFile : heldFile),
    keep: (file) => { if (onOpenFile) onOpenFile(file); else heldFile = file; },
    conversationState: () => conversationState,
    dismissConversation: () => { conversationState = "rest"; },
    root: () => paneRoot
  });
</script>

<svelte:window onkeydown={artifact.closeOnEscape} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div bind:this={paneRoot} use:conversationDock use:dismissOutsideConversation class={`manager-page ${className}`} {...attributes} onclick={artifact.claimPress}>
  <div class="manager-reading">
    <main class="manager-doc" data-page-scroll>
      <div class="manager-column">{@render children()}</div>
    </main>
    {#if artifact.shown}
      <ArtifactPreview
        target={artifact.shown}
        registerArtifactFrame={dismissal.registerArtifactFrame}
        reloadSignal={artifact.reloadSignal}
        bind:element={artifact.element}
        history={artifact.history}
        onRefresh={artifact.refresh}
        onClose={() => void artifact.close()}
        answersTo={artifact.origin === "conversation" || artifact.shown.kind === "conversation-file" ? owner : null}
        revealed={artifact.revealed}
        onReveal={artifact.reveal}
      />
    {/if}
  </div>
  <div class="conversation-layer" data-artifact-origin="conversation">
    <div class="conversation-column">{@render conversation()}</div>
  </div>
</div>

<style>
  .manager-doc { scrollbar-gutter:auto; }
  .manager-column { font-family:var(--font-ui); font-size:15px; line-height:1.6; }
</style>
