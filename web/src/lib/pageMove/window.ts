import { untrack } from "svelte";
import { parseShellDestination, type ShellDestination } from "../shellDestination";
import { opensInPlace } from "../workspaceRailInteraction";
import { rememberPlace } from "./returnPlace";
import { lookAtPhoneHistory, phonePlace, replaceAddress } from "./travel.svelte";
import { visit } from "./visit";

export function currentPage(): ShellDestination {
  let destination = parseShellDestination(window.location.hash);
  if (untrack(() => phonePlace.on) && destination.workspace?.selection.kind === "none") destination = parseShellDestination("#/review");
  replaceAddress(destination.hash);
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

export function followPages(show: (page: ShellDestination) => void): () => void {
  let hash = location.hash;
  const changed = (event: Event) => {
    // Layer steps can keep the same address. A traversal can send both events.
    lookAtPhoneHistory(event);
    if (location.hash === hash) return;
    window.dispatchEvent(new Event("page-leave"));
    const page = currentPage();
    hash = page.hash;
    show(page);
  };
  window.addEventListener("click", followLink);
  window.addEventListener("popstate", changed);
  window.addEventListener("hashchange", changed);
  return () => {
    window.removeEventListener("click", followLink);
    window.removeEventListener("popstate", changed);
    window.removeEventListener("hashchange", changed);
  };
}
