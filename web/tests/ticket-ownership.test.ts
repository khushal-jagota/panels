import { describe, expect, it } from "vitest";
import {
  managerHeading,
  ticketFacts,
  ticketPageMark,
  workspaceMark
} from "./support/screenReadings";

describe("a Stage the worker owns", () => {
  const workerOwned = ticketFacts({ stage: "needs_brief" });

  it("reads as its Worker's instead", () => {
    expect(workspaceMark(workerOwned)).toBeNull();
    expect(managerHeading(workerOwned)).toBe("With staff");
    expect(ticketPageMark(workerOwned)).toBe("current-running");
  });
});

describe("a Paired stage", () => {
  const userOwned = ticketFacts({ stage: "needs_brief", stage_ownership: "user" });

  it("uses the same label in both lists", () => {
    expect(workspaceMark(userOwned)).toBe("With you");
    expect(managerHeading(userOwned)).toBe("With you");
    expect(ticketPageMark(userOwned)).toBe("current-assigned");
  });

  it("still yields to a proposal he has to approve", () => {
    const parked = ticketFacts({ stage_ownership: "user", ticket_status: "awaiting_approval" });
    expect(workspaceMark(parked)).toBe("Needs your review");
  });
});
