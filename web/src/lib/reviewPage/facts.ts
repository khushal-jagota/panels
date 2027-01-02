import type { AvatarsResponse } from "../../../../server/managers/contracts";
import { shownAvatar } from "../avatars/avatars.svelte";
import { canvasPixels, feltLook, loadFelt, paintFelt, type FeltLook } from "../avatars/felt";
import type { ReviewSummary } from "../navigation/contracts";
import type { WebReviewCard } from "../review/queue";

/** What the final page of The Boss gets. The guide of `staff review-page` describes it. */
export type ReviewPageFacts = {
  new: number;
  skipped: number;
  total: number;
  working: number;
  cards: { key: string; title: string; kind: "proposal" | "question" | "message" | "working_text" | "claims"; skipped: boolean; waiting_since: number; from: string }[];
  /** The Boss, with the ID "chief", and each active Manager. */
  staff: { id: string; name: string; face: string; cards: number }[];
};

export const staffOf = ({ manager_id }: WebReviewCard) => manager_id ?? "chief";

export function reviewPageFacts(summary: ReviewSummary, working: number | null, cards: readonly WebReviewCard[],
  managers: readonly { id: string; title: string }[], faces: Readonly<Record<string, string>>): ReviewPageFacts {
  const staff = [{ id: "chief", name: "The Boss" }, ...managers.map(({ id, title }) => ({ id, name: title }))]
    .map((one) => ({ ...one, face: faces[one.id] ?? "", cards: cards.filter((card) => staffOf(card) === one.id).length }));
  return {
    ...summary, total: summary.new + summary.skipped, working: working ?? 0, staff,
    cards: cards.map((card) => {
      const { item } = card;
      const kinds: string[] = item.review_item_type === "page" ? item.parts.map((part) => part.review_item_type) : [item.review_item_type];
      const kind = (["ask", "proposal", "message", "working_text", "claims"] as const).find((each) => kinds.includes(each))!;
      return { key: card.key, title: item.title, kind: kind === "ask" ? "question" : kind, skipped: card.skipped, waiting_since: item.waiting_since, from: staffOf(card) };
    }),
  };
}

const FACE_PX = 300;
const portraitCache = new Map<string, Promise<string>>();

async function portrait(look: FeltLook): Promise<string> {
  await loadFelt(look.character);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = canvasPixels(FACE_PX);
  return paintFelt(canvas, FACE_PX, "hero", look) ? canvas.toDataURL("image/webp", 0.9) : "";
}

function cachedPortrait(key: string, look: FeltLook): Promise<string> {
  const cached = portraitCache.get(key);
  if (cached) return cached;
  const pending = portrait(look).then((url) => {
    if (!url && portraitCache.get(key) === pending) portraitCache.delete(key);
    return url;
  }, (error) => {
    if (portraitCache.get(key) === pending) portraitCache.delete(key);
    throw error;
  });
  portraitCache.set(key, pending);
  return pending;
}

/** A navigation update can replace the Manager list while the same pictures are still loading. */
export function staffFaces(show: (faces: Record<string, string>) => void) {
  type Face = { key: string; picture: Promise<string> };
  let current = new Map<string, Face>();
  return (data: AvatarsResponse, ids: readonly string[]) => {
    const next = new Map<string, Face>();
    for (const id of ids) {
      const drawn = shownAvatar(data, id === "chief" ? { kind: "chief" } : { kind: "manager", id });
      if (!drawn) continue;
      const look = feltLook(drawn.avatar, drawn.colour, drawn.black_and_white);
      const key = JSON.stringify(look);
      const kept = current.get(id);
      next.set(id, kept?.key === key ? kept : { key, picture: cachedPortrait(key, look) });
    }
    if (next.size === current.size && [...next].every(([id, face]) => current.get(id) === face)) return;
    current = next;
    const pending = [...next].map(async ([id, face]) => {
      try { return [id, await face.picture] as const; }
      catch {
        if (current.get(id) === face) current.delete(id);
        return [id, ""] as const;
      }
    });
    void Promise.all(pending).then((entries) => {
      if (current === next) show(Object.fromEntries(entries));
    });
  };
}
