import type { Avatar, AvatarColour } from "../../../../server/managers/logic/avatar";
import type { AvatarsResponse, AvatarEntry, ManagerAvatarEntry } from "../../../../server/managers/contracts";
import { mutateJsonAndWaitForScreen } from "../mutate";
import { changeSticker, stickerLook } from "../stickers/sheet.svelte";

export type StaffOwner = { kind: "chief" } | { kind: "manager"; id: string };
export type AvatarOwner = StaffOwner | { kind: "sticker"; id: string };
export const ownerKey = (owner: AvatarOwner) => owner.kind === "chief" ? "chief" : owner.id;

/** The Boss has no black and white choice, so his entry leaves it out. */
type Entry = AvatarEntry & Partial<Pick<ManagerAvatarEntry, "black_and_white">>;
export type Look = Pick<Entry, "avatar" | "colour" | "black_and_white">;
const drafts = $state<Record<string, Look>>({});

export function setDraft(owner: AvatarOwner, look: Look) { drafts[ownerKey(owner)] = look; }
export function clearDraft(owner: AvatarOwner) { delete drafts[ownerKey(owner)]; }

const managersById = new WeakMap<AvatarsResponse, Map<string, ManagerAvatarEntry>>();
function managerEntry(data: AvatarsResponse, id: string): ManagerAvatarEntry | null {
  let index = managersById.get(data);
  if (!index) {
    index = new Map(data.managers.map((entry) => [entry.id, entry]));
    managersById.set(data, index);
  }
  return index.get(id) ?? null;
}

export function savedEntry(data: AvatarsResponse | undefined, owner: AvatarOwner): Entry | null {
  if (owner.kind === "sticker") {
    const look = stickerLook(owner.id);
    return look && { ...look, avatar_default: look.avatar, colour_default: look.colour };
  }
  if (!data) return null;
  return owner.kind === "chief" ? data.chief : managerEntry(data, owner.id);
}
export function shownAvatar(data: AvatarsResponse | undefined, owner: AvatarOwner): Look | null {
  const entry = savedEntry(data, owner);
  if (!entry) return null;
  return drafts[ownerKey(owner)] ?? entry;
}

/**
 * A null manager id means the Chief, not an unassigned Ticket, including Tickets with a project.
 */
export function seamColourOf(managerId: string | null, data: AvatarsResponse | undefined) {
  return shownAvatar(data, managerId === null ? { kind: "chief" } : { kind: "manager", id: managerId })?.colour ?? null;
}

export const sameAvatar = (a: Avatar, b: Avatar) => a.character === b.character && a.eyes === b.eyes;

/** The draft stays on screen until the read shows the saved avatar, so nothing flashes back. */
export async function saveAvatar(owner: AvatarOwner, { avatar, colour, black_and_white }: Look, entry: Entry): Promise<void> {
  if (owner.kind === "sticker") return changeSticker(owner.id, { avatar, colour, black_and_white });
  const body = {
    avatar: sameAvatar(avatar, entry.avatar_default) ? null : avatar,
    colour: colour === entry.colour_default ? null : colour,
    ...(owner.kind === "manager" && { black_and_white }),
  };
  await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(ownerKey(owner))}`, { method: "PATCH", body });
}

/** The Boss has another look than the one he came with. Then the live one sits in the office. */
export function bossLooksDifferent(data: AvatarsResponse | undefined): boolean {
  const saved = savedEntry(data, { kind: "chief" }), look = shownAvatar(data, { kind: "chief" });
  return !!saved && !!look && !(sameAvatar(look.avatar, saved.avatar_default) && look.colour === saved.colour_default);
}
