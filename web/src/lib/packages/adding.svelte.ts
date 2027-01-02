import { SvelteMap } from "svelte/reactivity";
import type { Manager } from "../../../../server/managers/contracts";
import type { PackageHere, PackageListResponse, PackageResponse } from "../../../../server/packages/contracts";
import { MAKE_ROOM_MS } from "../motion/timings";
import { move } from "../motion/engine";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { queries } from "../queryCatalogue";
import type { ResourceQueryData } from "../resourceVersions/query";
import { errorMessage } from "../ui";
import { fly, restingBox } from "./pictureFlight";

/** The Adds that run or failed, so the card and the page of a package say the same. */
export const adding = new SvelteMap<string, { error: string | null }>();

const SIDEBAR_WAIT_MS = 5000;

type SidebarCard = { card: HTMLElement; face: HTMLElement; name: HTMLElement };

/** The card of the new Manager, with its character and its name still unseen. */
function sidebarCard(managerId: string): Promise<SidebarCard | null> {
  const rail = document.querySelector<HTMLElement>("[data-active-work-scroll]");
  // The sidebar is hidden, or this is a phone.
  if (!rail?.checkVisibility({ visibilityProperty: true })) return Promise.resolve(null);
  return new Promise((done) => {
    let name: HTMLElement | null = null;
    const look = () => {
      const card = rail.querySelector<HTMLElement>(`[data-manager="${CSS.escape(managerId)}"]`);
      name = card?.querySelector<HTMLElement>(".item-name") ?? null;
      if (name) name.style.visibility = "hidden";
      // The look of the Manager comes with another read than its name.
      const face = card?.querySelector<HTMLElement>(".rail-avatar");
      if (!card || !name || !face) return;
      face.style.visibility = "hidden";
      end({ card, face, name });
    };
    const end = (found: SidebarCard | null) => {
      changes.disconnect();
      clearTimeout(limit);
      if (!found && name) name.style.visibility = "";
      done(found);
    };
    const changes = new MutationObserver(look);
    const limit = setTimeout(() => end(null), SIDEBAR_WAIT_MS);
    changes.observe(rail, { childList: true, subtree: true });
    look();
  });
}

/** The sidebar makes space, then the character goes to its place, then the name appears. */
async function goToSidebar(managerId: string, picture: HTMLElement | null): Promise<void> {
  const character = picture?.querySelector("canvas");
  if (!character || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const found = await sidebarCard(managerId);
  if (!found) return;
  const { card, face, name } = found;
  card.scrollIntoView({ block: "nearest" });
  await new Promise((done) => setTimeout(done, MAKE_ROOM_MS));
  if (face.isConnected && character.isConnected) await fly(character, character.getBoundingClientRect(), restingBox(face));
  face.style.visibility = name.style.visibility = "";
  move(name, { opacity: 1 }, "state", { from: { opacity: 0 } });
}

export async function addPackage(id: string, picture: HTMLElement | null, contentHash?: string, accounts: Record<string,string> = {}): Promise<void> {
  if (adding.get(id)?.error === null) return;
  adding.set(id, { error: null });
  let manager: Manager;
  try {
    ({ manager } = await mutateJson<{ manager: Manager }>(`/api/packages/${encodeURIComponent(id)}/add`, { method: "POST", body: { content_hash: contentHash, accounts, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } }));
  } catch (failure) {
    // The package can be new, or it can be here already after another tab or a lost answer.
    await queryClient.invalidateQueries({ queryKey: ["packages"] });
    adding.set(id, { error: errorMessage(failure) });
    return;
  }
  const here = <Entry extends PackageHere>(entry: Entry): Entry => ({ ...entry, added_manager_id: manager.id });
  queryClient.setQueryData<ResourceQueryData<PackageListResponse>>(queries.packages().queryKey, (read) =>
    read && { ...read, body: { ...read.body, packages: read.body.packages.map((entry) => (entry.id === id ? here(entry) : entry)) } });
  queryClient.setQueryData<ResourceQueryData<PackageResponse>>(queries.package(id).queryKey, (read) => read && { ...read, body: here(read.body) });
  adding.delete(id);
  await goToSidebar(manager.id, picture);
}
