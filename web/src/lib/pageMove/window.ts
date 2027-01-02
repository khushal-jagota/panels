import { leavePictures, forgetPictures } from "../packages/pictureFlight";
import { changedGroupVisit, visitGroups } from "../groupsLeft";
import { pageAt } from "../pageSwipe/pageAddress";
import { tick, untrack } from "svelte";
import { parseShellDestination, type ShellDestination } from "../shellDestination";
import { opensInPlace } from "../workspaceRailInteraction";
import { leftPage, rememberPlace } from "./returnPlace";
import { lookAtPhoneHistory, phonePlace, replaceAddress } from "./travel.svelte";
import { visit } from "./visit";

export function currentPage(): ShellDestination {
  let destination = parseShellDestination(window.location.hash);
  if (untrack(() => phonePlace.on) && destination.workspace?.selection.kind === "none") destination = parseShellDestination("#/review");
  replaceAddress(destination.hash);
  if (window.history) {
    const stamp = history.state?.groupVisit;
    const id = visitGroups(pageAt(destination.hash), stamp);
    if (id && stamp !== id) history.replaceState({ ...history.state, groupVisit: id }, "");
  }
  rememberPlace(destination.hash);
  return destination;
}

function followLink(event: MouseEvent): void {
  if (event.defaultPrevented || !opensInPlace(event)) return;
  const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]");
  if (!link || link.hasAttribute("download") || link.target && link.target !== "_self") return;
  if (!link.hash.startsWith("#/") || link.origin !== location.origin ||
      link.pathname !== location.pathname || link.search !== location.search) return;
  event.preventDefault();
  visit(link.hash);
}

type BeforeChange = (from: string, to: string, back: boolean, key?: string) => void;
let prepare: BeforeChange | undefined;
export function beforePageChange(listener: BeforeChange): () => void {
  prepare = listener;
  return () => { prepare = undefined; };
}

export function followPages(show: (page: ShellDestination) => void): () => void {
  let hash = location.hash;
  type Entries = EventTarget & { currentEntry: { key: string } | null };
  const entries = (window as Window & { navigation?: Entries }).navigation;
  const previous = history.scrollRestoration;
  history.scrollRestoration = "manual";
  const changed = (event: Event) => {
    if (event.type === "currententrychange" && phonePlace.on) return;
    // Layer steps can keep the same address. A traversal can send both events.
    lookAtPhoneHistory(event);
    if (location.hash === hash) {
      // History can jump straight between two visits to the same Manager.
      if (changedGroupVisit(history.state?.groupVisit)) {
        prepare?.(hash, hash, true, entries?.currentEntry?.key);
        visitGroups(pageAt(hash), history.state.groupVisit);
      }
      return;
    }
    leftPage(hash, location.hash);
    window.dispatchEvent(new Event("page-leave"));
    const type = (event as Event & { navigationType?: string }).navigationType;
    const back = type ? type === "traverse" : event.type === "popstate" && !!history.state?.pageMove;
    if (!entries && !phonePlace.on && !history.state?.pageMove) history.replaceState({ ...history.state, pageMove: true }, "");
    const differentPage = pageAt(hash) !== pageAt(location.hash);
    if (differentPage) leavePictures();
    prepare?.(hash, location.hash, back, entries?.currentEntry?.key);
    hash = location.hash;
    const page = currentPage();
    hash = page.hash;
    show(page);
    if (differentPage) void tick().then(forgetPictures);
  };
  if (!entries && !phonePlace.on) history.replaceState({ ...history.state, pageMove: true }, "");
  entries?.addEventListener("currententrychange", changed);
  window.addEventListener("click", followLink);
  window.addEventListener("popstate", changed);
  window.addEventListener("hashchange", changed);
  return () => {
    history.scrollRestoration = previous;
    entries?.removeEventListener("currententrychange", changed);
    window.removeEventListener("click", followLink);
    window.removeEventListener("popstate", changed);
    window.removeEventListener("hashchange", changed);
  };
}
