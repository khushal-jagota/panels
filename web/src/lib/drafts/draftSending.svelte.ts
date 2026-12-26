import { createQuery } from "@tanstack/svelte-query";
import type { DraftProposalView } from "../../../../server/shared/draftProposal";
import { connectionStatus } from "../liveSocket";
import { mutateJson } from "../mutate";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import type { PendingTicketProposal } from "../types";
import { PlannerFetchError } from "../api";

export type DraftAnswer = "send" | "went_out" | "not_sent";
export type DraftChoice = { answer: DraftAnswer; label: string; disabled: boolean };
export type DraftSendingState = ReturnType<typeof draftSending>;

const CHOICES: Partial<Record<DraftProposalView["state"], readonly Omit<DraftChoice, "disabled">[]>> = {
  waits: [{ answer: "send", label: "Send" }],
  failed: [{ answer: "send", label: "Send again" }],
  unknown: [{ answer: "not_sent", label: "It did not go out" }, { answer: "went_out", label: "It went out" }]
};

/** Send, and what happened after it. Call it while a component starts. */
export function draftSending(ticketId: string, proposal: Pick<PendingTicketProposal, "proposal_id">, draftId: string) {
  const options = queries.draftProposal(ticketId, draftId);
  const query = createQuery(() => options);
  let pressed = $state<DraftAnswer | null>(null);
  let error = $state<unknown>(null);
  /** When no answer came to a press. The next state from the home says what is true. */
  let missedAt = $state(0);
  let status = $state("");
  $effect(() => connectionStatus.subscribe((value) => { status = value; }));
  const offline = $derived(status === "unreachable" || status === "offline");
  const view = $derived(query.data);
  return {
    get view() { return view; },
    get error() { return error ?? query.error; },
    get offline() { return offline || missedAt > query.dataUpdatedAt; },
    get goesOut() { return pressed === "send" || view?.state === "sending" || view?.state === "sent"; },
    /** A press did not work, or none can work now. */
    get held() { return !!view && (view.state !== "waits" || !!view.block); },
    get choices(): DraftChoice[] {
      return (view && CHOICES[view.state] || []).map((choice) => ({ ...choice, disabled: pressed !== null || offline || (choice.answer === "send" && !!view?.block) }));
    },
    /** True when the home took the press. */
    async press(answer: DraftAnswer, note: string): Promise<boolean> {
      if (!view || pressed) return false;
      pressed = answer; error = null; missedAt = 0;
      const { card_id, state } = view;
      try {
        await mutateJson(`/api/tickets/${encodeURIComponent(ticketId)}/drafts/${answer === "send" ? "send" : "result"}`, {
          method: "POST",
          body: { card_id, proposal_id: proposal.proposal_id, message: note.trim() || null, ...(answer === "send" ? { state } : { went_out: answer === "went_out" }) }
        });
        return true;
      } catch (problem) {
        // The home can have taken it, so the state below says what is true.
        if (problem instanceof PlannerFetchError && ["network", "timeout"].includes(problem.code)) missedAt = Date.now();
        else error = problem;
        return false;
      } finally {
        await queryClient.invalidateQueries({ queryKey: options.queryKey }).catch(() => undefined);
        pressed = null;
      }
    }
  };
}
