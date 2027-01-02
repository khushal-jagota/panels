import { stories } from "../../../server/sidebar/stories";
import { mutateJson } from "./mutate";
import { chooseInSidebar, phonePlace } from "./pageMove/travel.svelte";
import { visit } from "./pageMove/visit";
import { settingsHref } from "./settings/address";
import type { SidebarCard } from "./sidebarCards";

export async function storyTurn(managers: number, wide: boolean, hasOffer: boolean, dismiss: (card: SidebarCard) => void): Promise<SidebarCard | null> {
  const eligible = stories.filter(s => s.relevant({ managers, wide })).map(s => s.id);
  const { story } = await mutateJson<{ story: string | null }>("/api/sidebar/turn", { method: "POST", body: { eligible, hasOffer } });
  const found = stories.find(s => s.id === story);
  if (!found) return null;
  const { id, title, line } = found;
  const card: SidebarCard = {
    id: "story-" + id, kind: "offer", size: "medium", title, line, action: "Open",
    pictureAddress: `/files/stories/${id}/picture.webp`,
    press() {
      dismiss(card);
      const href = settingsHref("stories", id);
      if (phonePlace.on) chooseInSidebar(href);
      else visit(href);
    },
  };
  return card;
}
