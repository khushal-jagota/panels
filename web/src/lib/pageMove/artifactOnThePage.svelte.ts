import { artifactForPressOnThePage, artifactOriginOfPress } from "../managedArtifactPress";
import { fadeViewer } from "./artifactViewer.svelte";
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
  keep: (file: ViewerTarget | null) => void;
  conversationState: () => ConversationState;
  dismissConversation: () => void;
  root: () => HTMLElement | null;
}) {
  let reloadSignal = $state(0);
  let revealed = $state(false);
  let openedFrom = $state<OpenedFrom | null>(null);
  let element = $state<HTMLElement | null>(null);
  let whatHadFocus: HTMLElement | null = null;
  let places = $state<ViewerTarget[]>([]);
  let placeIndex = $state(0);
  function shownPlace(): number {
    const shown = host.shown();
    if (!shown) return -1;
    const key = previewHashHref(shown);
    const place = places[placeIndex];
    if (place && previewHashHref(place) === key) return placeIndex;
    return places.findIndex(candidate => previewHashHref(candidate) === key);
  }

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

  function show(file: ViewerTarget | null, origin: string | null = null): void {
    openedFrom = file && origin ? { file: previewHashHref(file), origin } : null;
    if (file) keepPlace({ file: previewHashHref(file), origin });
    if (file && !host.shown()) {
      whatHadFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    places = file ? [file] : [];
    placeIndex = 0;
    if (!file || !host.shown()) revealed = false;
    else if (revealed && host.conversationState() === "opened") host.dismissConversation();
    host.keep(file);
    if (!file) {
      const had = whatHadFocus;
      whatHadFocus = null;
      queueMicrotask(() => giveTheKeyboardBack(had));
    }
  }

  function origin(): string | null {
    const shown = host.shown();
    if (!shown) return null;
    const file = previewHashHref(shown);
    return openedFrom?.file === file ? openedFrom.origin : keptPlace(file);
  }

  function moveTo(file: ViewerTarget, index: number, next: ViewerTarget[]): void {
    const from = origin();
    openedFrom = from ? { file: previewHashHref(file), origin: from } : null;
    keepPlace({ file: previewHashHref(file), origin: from });
    places = next;
    placeIndex = index;
    host.keep(file);
  }

  function reveal(): void {
    if (revealed || !host.shown()) return;
    void fadeViewer("in", () => {
      if (!host.shown()) return;
      revealed = true;
      if (host.conversationState() === "opened") host.dismissConversation();
    });
  }

  function close(fades = true): Promise<void> {
    if (!host.shown()) return Promise.resolve();
    if (!revealed || !fades) {
      show(null);
      return Promise.resolve();
    }
    // A host that keeps the file in the address hears the change a task later and only then takes
    // the viewer away.
    return fadeViewer("out", () => show(null));
  }

  $effect(() => {
    if (!host.shown()) revealed = false;
  });

  const history = {
    follow(file: ViewerTarget): void {
      const index = shownPlace();
      const previous = index >= 0 ? places.slice(0, index + 1) : [host.shown()!];
      moveTo(file, previous.length, [...previous, file]);
    },
    get canGoBack(): boolean {
      return shownPlace() > 0;
    },
    get canGoForward(): boolean {
      const index = shownPlace();
      return index >= 0 && index < places.length - 1;
    },
    back(): void {
      const index = shownPlace();
      if (index > 0) moveTo(places[index - 1], index - 1, places);
    },
    forward(): void {
      const index = shownPlace();
      if (index >= 0 && index < places.length - 1) moveTo(places[index + 1], index + 1, places);
    }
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
      if (!revealed) { void close(); return; }
      if (event.defaultPrevented || host.conversationState() === "opened") return;
      event.preventDefault();
      void close();
    }
  };
}
