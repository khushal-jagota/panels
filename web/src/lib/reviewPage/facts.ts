import type { AvatarsResponse } from "../../../../server/managers/contracts";
import { shownAvatar } from "../avatars/avatars.svelte";
import { canvasPixels, feltLook, loadFelt, paintFelt } from "../avatars/felt";
import type { ReviewSummary } from "../navigation/contracts";
import type { WebReviewCard } from "../review/queue";

/** What the final page of The Boss gets. The guide of `panels review-page` describes it. */
export type ReviewPageFacts = {
  new: number;
  skipped: number;
  total: number;
  working: number;
  cards: { key: string; title: string; kind: "proposal" | "question" | "message" | "claims"; skipped: boolean; waiting_since: number; from: string }[];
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
      const kinds: string[] = item.review_item_type === "claims" ? ["claims"] : item.parts.map((part) => part.review_item_type);
      const kind = (["ask", "proposal", "message", "claims"] as const).find((each) => kinds.includes(each))!;
      return { key: card.key, title: item.title, kind: kind === "ask" ? "question" : kind, skipped: card.skipped, waiting_since: item.waiting_since, from: staffOf(card) };
    }),
  };
}

const FACE_PX = 300;
/** The characters as pictures, because a sealed page cannot load one. */
export async function staffFaces(data: AvatarsResponse, ids: readonly string[]): Promise<Record<string, string>> {
  const faces = await Promise.all(ids.map(async (id) => {
    const drawn = shownAvatar(data, id === "chief" ? { kind: "chief" } : { kind: "manager", id });
    if (!drawn) return [id, ""];
    const look = feltLook(drawn.avatar, drawn.colour, drawn.black_and_white);
    await loadFelt(look.character);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = canvasPixels(FACE_PX);
    return [id, paintFelt(canvas, FACE_PX, "hero", look) ? canvas.toDataURL("image/webp", 0.9) : ""];
  }));
  return Object.fromEntries(faces);
}
