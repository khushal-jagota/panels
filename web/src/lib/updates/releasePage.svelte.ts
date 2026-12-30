import { visit } from "../pageMove/visit";
import { mutateJson } from "../mutate";
import { chooseInSidebar, phonePlace } from "../pageMove/travel.svelte";
import type { SidebarCard } from "../sidebarCards";
import type { UpdateCardState } from "./logic/presentation";
import type { UpdateStatus } from "./contracts";

export const RELEASE_PAGE_HREF = "#/what-has-changed";

/** The update whose card this window took away, before the home says so. */
const seen = $state<{ attempt: string | null }>({ attempt: null });

/** The card takes the place of the short “Updated”, and stays until somebody opens or closes it. */
export function releasePageCard(status: UpdateStatus | undefined, state: UpdateCardState | null): SidebarCard | null {
  const page = status?.release_page, attempt = status?.attempt?.attempt_id;
  if (!page?.waits || !attempt || seen.attempt === attempt || (state && state !== "done" && state !== "check_unavailable")) return null;
  const takeAway = () => {
    seen.attempt = attempt;
    void mutateJson(`/api/updates/attempts/${encodeURIComponent(attempt)}/release-page-seen`, { method: "POST" })
      .catch((error) => console.warn("The home did not save that the page of the release was seen:", error));
  };
  return { id: "what-has-changed", kind: "news", size: "medium", pictureAddress: "/files/what-has-changed/picture.webp",
    title: "What has changed", line: page.line, action: "Open", close: takeAway,
    press: () => { takeAway(); if (phonePlace.on) chooseInSidebar(RELEASE_PAGE_HREF); else visit(RELEASE_PAGE_HREF); } };
}
