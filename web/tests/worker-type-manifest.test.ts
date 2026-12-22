import { describe, expect, it } from "vitest";

import { PlannerFetchError } from "../src/lib/api";
import { manifestWorkerTypeIsUnknown } from "../src/lib/queryCatalogue";

describe("a single Worker type manifest that is not there", () => {
  it("reads an absent Worker type as absent, by status or by code", () => {
    expect(
      manifestWorkerTypeIsUnknown(
        new PlannerFetchError("no such worker type", "not_found", { status: 404 })
      )
    ).toBe(true);
    // A bare HTTP 404 carries only the status, not the canonical error code, so the status check
    // must stay.
    expect(
      manifestWorkerTypeIsUnknown(new PlannerFetchError("HTTP 404", "http_error", { status: 404 }))
    ).toBe(true);
    expect(
      manifestWorkerTypeIsUnknown(new PlannerFetchError("gone", "not_found", {}))
    ).toBe(true);
  });

  it("does not read a broken read as an absent Worker type", () => {
    // In these cases the screen must say something went wrong, not claim the Ticket's Worker type
    // is not installed.
    expect(
      manifestWorkerTypeIsUnknown(new PlannerFetchError("HTTP 500", "http_error", { status: 500 }))
    ).toBe(false);
    expect(
      manifestWorkerTypeIsUnknown(
        new PlannerFetchError("not permitted", "authorization", { status: 403 })
      )
    ).toBe(false);
    expect(manifestWorkerTypeIsUnknown(new Error("network down"))).toBe(false);
    expect(manifestWorkerTypeIsUnknown(null)).toBe(false);
    expect(manifestWorkerTypeIsUnknown(undefined)).toBe(false);
  });
});
