import { WORKER_STATUS_LABEL } from "../../server/tickets/logic/status_presentation";
import { AGENT_STATUS_WORDS, ticketStatusLabel } from "../../server/tickets/logic/agent_status_words";
import { describe, expect, it } from "vitest";
import {
  managerHeading,
  ticketFacts,
  ticketPageMark,
  workspaceMark
} from "./support/screenReadings";

describe("a worker that holds the claim but is between turns", () => {
  // A worker that ends its turn to wait on a long job still holds an agent_owned claim until the
  // step comes back.
  const held = ticketFacts({ ticket_status: "agent_owned" });

  it("still reads as the agent's on every screen", () => {
    expect(workspaceMark(held)).toBeNull();
    expect(managerHeading(held)).toBe(WORKER_STATUS_LABEL);
    expect(ticketPageMark(held)).toBe("current-running");
    expect(ticketStatusLabel(held.ticket_status)).toBe(AGENT_STATUS_WORDS.worker_owned);
    expect(ticketStatusLabel("agent")).toBe(AGENT_STATUS_WORDS.worker_owned);
  });
});

describe("a live turn with no claim behind it", () => {
  it("reads the same, so neither fact alone is the carrier", () => {
    const running = ticketFacts({ working: true });
    expect(workspaceMark(running)).toBe("Working");
    expect(ticketPageMark(running)).toBe("current-running");
  });
});

describe("a broken worker", () => {
  const broken = ticketFacts({ ticket_status: "agent_owned", last_turn_failed: true });

  it("is named before the work it holds", () => {
    expect(workspaceMark(broken)).toBe("Stuck");
    expect(managerHeading(broken)).toBe("Stuck");
    expect(ticketPageMark(broken)).toBe("errored");
  });
});

describe("a proposal parked for an agent while its Worker's turn still runs", () => {
  it("reads as awaiting the agent on every screen that names its group", () => {
    const parked = ticketFacts({ ticket_status: "awaiting_approval", ceiling_holder: { kind: "chief", id: "chief" }, working: true });
    // The sidebar row shows its one mark: the running turn outranks the grey Review icon.
    expect(workspaceMark(parked)).toBe("Working");
    expect(managerHeading(parked)).toBe("Needs Manager review");
    expect(ticketPageMark(parked)).toBe("current-awaiting-approval");
  });
});
