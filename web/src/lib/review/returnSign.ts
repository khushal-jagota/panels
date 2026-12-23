import type { SidebarCard } from "../sidebarCards";
import type { ReturnedDecision, SavedDecision } from "./contracts";
import { decisionCounted, forgetReturnedDecisions, returnedTicket, TICKET_DELETED } from "./decision";
import { cameBackLine, sendingLine, settledLine, wentThroughLine } from "./decisionWords";

/** What the screens know when the sign is drawn. */
type SignView = {
  waiting: SavedDecision[];
  returned: ReturnedDecision[];
  /** If the Ticket waits for a decision now. Null while the screens are not current. */
  waits: (ticketId: string) => boolean | "not_shown" | null;
  /** The Ticket of the card in Review, and the Ticket whose page is open. */
  review: string | null;
  page: string | null;
};

/**
 * What the connection sign says of decisions once the connection is back.
 *
 * A decision that came back leaves the sign only when the User opened it or closed the sign.
 * With a proposal that still waits, Review has its card. With none, the sign is the only place
 * that tells of it, so it stays and shows also after a reload.
 */
export function returnSign(open: (decision: ReturnedDecision, inReview: boolean) => void, redraw: () => void) {
  /** Waited when the connection came back, until the sign can say what became of them. */
  let returning: SavedDecision[] = [];
  let sent: SavedDecision[] = [];
  /** Came back in this return of the connection, and not opened yet. */
  let unopened = new Set<string>();
  /** How many came back in it. */
  let back = 0;
  /** The server's word on the Tickets that the screens do not show. Null while it is asked. */
  const asked = new Map<string, boolean | null>();
  function waitsNow(entry: ReturnedDecision, waits: SignView["waits"]): boolean | null {
    const seen = waits(entry.ticketId), id = entry.operationId;
    if (seen !== "not_shown") return seen;
    if (!asked.has(id)) {
      asked.set(id, null);
      void returnedTicket(entry).then(state => {
        if (state === null) asked.delete(id);
        else { asked.set(id, state === "waits"); redraw(); }
      });
    }
    return asked.get(id)!;
  }
  return {
    dropped(waiting: SavedDecision[]): void { returning = waiting; unopened = new Set(); },
    /** `shown` is the sign on screen, and `base` the one for a lost connection. */
    card(shown: SidebarCard | null, base: SidebarCard, { waiting, returned, waits, review, page }: SignView): SidebarCard | null {
      // One card from the drop to the end of the return: its words change in place, with no moment without words.
      const id = shown?.id ?? base.id;
      const sign = (phase: "sending" | "done", line = base.done!.line, more: Partial<SidebarCard> = {}, action?: string): SidebarCard =>
        ({ ...base, ...more, id, statusAction: undefined, phase, done: { ...base.done!, line, action } });
      if (returning.length) {
        const left = waiting.filter(entry => returning.some(({ operationId }) => operationId === entry.operationId));
        // An update or a sign-in comes first, and has its own card.
        if (left.some(entry => entry.held)) { returning = []; return null; }
        if (left.length) return sign("sending", sendingLine(returning));
        sent = returning;
        returning = [];
        unopened = new Set(returned.map(entry => entry.operationId).filter(id => sent.some(({ operationId }) => operationId === id)));
        back = unopened.size;
        // Another window can have sent it, and opened it since. Only a counted one "went through".
        if (!back) return sent.every(entry => decisionCounted(entry.operationId)) ? sign("done", wentThroughLine(sent)) : null;
        // Not all is well. If an open page shows each of them, there is no sign.
        shown = null;
      }
      const settled = (entry: ReturnedDecision) => entry.reason.code === TICKET_DELETED || waitsNow(entry, waits) === false;
      for (const entry of returned) {
        if ((entry.ticketId === review || entry.ticketId === page) && !settled(entry)) unopened.delete(entry.operationId);
      }
      const inReview = returned.filter(entry => unopened.has(entry.operationId) && !settled(entry));
      if (inReview.length) {
        return sign("done", cameBackLine(sent, back), {
          press: () => open(inReview[0], true), close: () => { unopened = new Set(); redraw(); },
        }, "Open it");
      }
      const lost = returned.find(entry => settled(entry) && (entry.reason.code === TICKET_DELETED || entry.ticketId !== page));
      if (lost) {
        const forget = () => forgetReturnedDecisions(({ operationId }) => operationId === lost.operationId);
        return lost.reason.code === TICKET_DELETED
          ? sign("done", settledLine(lost), { press: forget }, "Close")
          : sign("done", settledLine(lost), { press: () => open(lost, false), close: forget }, "Open it");
      }
      if (!shown || (shown.phase === "done" && shown.done?.action)) return null;
      return shown.phase === "done" ? shown : sign("done");
    },
  };
}
