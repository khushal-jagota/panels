import { artifactForPressOnThePage, artifactOriginOfPress } from "../managedArtifactPress";
import { changeLayoutAtOnce } from "./artifactViewer.svelte";
import { fileBeside } from "./steps";
import { offerConversation, returningConversationState } from "../pageSwipe/pagePlace.svelte";
import { previewHashHref, type ViewerTarget } from "../filePreview";
import type { ConversationState } from "../conversation/conversationState";

type OpenedFrom = { file: string; origin: string };
/** Kept by page and file, because a reload, Back and a new start of the Mac app open the file again. */
const placeKey = (file: string) => `panels:file-opened-from:${window.location.hash.split("?")[0]}\n${file}`;
function keepPlace({ file, origin }: { file: string; origin: string | null }): void {
  try {
    if (origin) localStorage.setItem(placeKey(file), origin);
    else localStorage.removeItem(placeKey(file));
  } catch { /* The place is known until the reload. */ }
}
function keptPlace(file: string): string | null {
  try { return localStorage.getItem(placeKey(file)); } catch { return null; }
}

export function createArtifactOnThePage(host: {
  shown: () => ViewerTarget | null;
  /** Shows this file, or none. The host gives each file its own step in the window's history, so that Back
   *  closes it. `moves`: the reader goes back to the page, and it slides in. */
  keep: (file: ViewerTarget | null, moves: boolean) => void;
  conversationState: () => ConversationState;
  setConversation: (state: ConversationState) => void;
  root: () => HTMLElement | null;
}) {
  let reloadSignal = $state(0);
  let revealed = $state(false);
  let openedFrom = $state<OpenedFrom | null>(null);
  let element = $state<HTMLElement | null>(null);
  let whatHadFocus: HTMLElement | null = null;
  /**
   * A focus() while the layer is inert is thrown away, so the hand-off waits until the layer
   * releases it.
   */
  function handOverTheKeyboard(target: HTMLElement): () => void {
    let cancelled = false;
    let waitingOn: MutationObserver | null = null;
    function give(): void {
      if (cancelled || !target.isConnected) return;
      const shut = target.closest("[inert]");
      if (shut) {
        // Watch whatever is holding the layer shut, and look again when it lets go,
        // because by then a different ancestor can be the one holding it.
        waitingOn?.disconnect();
        waitingOn = new MutationObserver(give);
        waitingOn.observe(shut, { attributes: true, attributeFilter: ["inert"] });
        return;
      }
      cancelled = true;
      waitingOn?.disconnect();
      target.focus({ preventScroll: true });
    }
    give();
    return () => {
      cancelled = true;
      waitingOn?.disconnect();
    };
  }

  $effect(() => offerConversation(host.setConversation));

  $effect(() => {
    const target = host.shown() ? element : null;
    if (!target) return;
    return handOverTheKeyboard(target);
  });

  /** Focusing something nobody can see drops the keyboard on the page. */
  function giveTheKeyboardBack(had: HTMLElement | null): void {
    if (had?.isConnected && !had.closest("[inert]")) {
      had.focus({ preventScroll: true });
      if (document.activeElement === had) return;
    }
    host
      .root()
      ?.querySelector<HTMLElement>("[data-conversation-rest-bar], [data-conversation-expand]")
      ?.focus({ preventScroll: true });
  }

  function show(file: ViewerTarget, origin: string | null): void {
    openedFrom = origin ? { file: previewHashHref(file), origin } : null;
    keepPlace({ file: previewHashHref(file), origin });
    if (!host.shown()) {
      revealed = false;
      whatHadFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else if (revealed && host.conversationState() === "opened") host.setConversation("rest");
    host.keep(file, false);
  }

  function origin(): string | null {
    const shown = host.shown();
    if (!shown) return null;
    const file = previewHashHref(shown);
    return openedFrom?.file === file ? openedFrom.origin : keptPlace(file);
  }

  function reveal(): void {
    if (revealed || !host.shown()) return;
    changeLayoutAtOnce(() => {
      revealed = true;
      // Back to a file with the conversation open over it finds both.
      if (host.conversationState() === "opened" && returningConversationState() !== "opened") host.setConversation("rest");
    });
  }

  /** `moves`: the reader closes the file. A file that closes by itself, or under a decision, goes at once. */
  function close(moves = true): void {
    if (host.shown()) changeLayoutAtOnce(() => host.keep(null, moves && revealed));
  }

  let wasShown = false;
  $effect(() => {
    const isShown = host.shown() !== null;
    if (!isShown) {
      revealed = false;
      if (wasShown) {
        const had = whatHadFocus;
        whatHadFocus = null;
        queueMicrotask(() => giveTheKeyboardBack(had));
      }
    }
    wasShown = isShown;
  });

  const history = {
    follow(file: ViewerTarget): void {
      const from = origin();
      openedFrom = from ? { file: previewHashHref(file), origin: from } : null;
      keepPlace({ file: previewHashHref(file), origin: from });
      host.keep(file, false);
    },
    get canGoBack(): boolean { void host.shown(); return fileBeside(-1); },
    get canGoForward(): boolean { void host.shown(); return fileBeside(1); }
  };

  return {
    history,
    get shown(): ViewerTarget | null {
      return host.shown();
    },
    get origin(): string | null {
      return origin();
    },
    get revealed(): boolean {
      return revealed;
    },
    reveal,
    get reloadSignal(): number {
      return reloadSignal;
    },
    get element(): HTMLElement | null {
      return element;
    },
    set element(value: HTMLElement | null) {
      element = value;
    },
    refresh(): void {
      reloadSignal += 1;
    },
    close,
    claimPress(event: MouseEvent): void {
      const file = artifactForPressOnThePage(event);
      if (!file) return;
      event.preventDefault();
      const inside = host.shown() !== null && element?.contains(event.target as Node);
      if (inside) history.follow(file);
      else show(file, artifactOriginOfPress(event));
    },
    /**
     * Escape cancels a file still being waited for, whatever else the same press does; an open
     * full conversation over the artifact takes Escape first.
     */
    closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !host.shown()) return;
      if (!revealed) { close(); return; }
      if (event.defaultPrevented || host.conversationState() === "opened") return;
      event.preventDefault();
      close();
    }
  };
}
