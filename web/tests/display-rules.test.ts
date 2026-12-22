// One rule for each value that many screens show. A screen that keeps its own copy brings back
// "30 h ago" beside "1 d ago", or a limit that names more than Panels accepts.
import { expect, it } from "vitest";
import { ageText } from "../src/lib/age";
import { byteSizeText } from "../src/lib/byteSize";
import { deviceText } from "../src/lib/settings/statusText";
import { observedLine, type UsageAccounts } from "../src/lib/usage/usageAccounts";
import { MAX_ATTACHMENT_BYTES } from "../../server/conversation/attachment_policy";

const now = Date.UTC(2026, 11, 22, 12, 0);
const hoursAgo = (hours: number) => now - hours * 3_600_000;

it("gives an age in days from 24 hours on, in usage and in Settings too", () => {
  expect([0, 0.5, 23.99, 24, 30, 47.9, 48, 960].map((hours) => ageText(hoursAgo(hours), now)))
    .toEqual(["just now", "30 min ago", "23 h ago", "1 d ago", "1 d ago", "1 d ago", "2 d ago", "40 d ago"]);
  const usage = { observed_at: new Date(hoursAgo(30)).toISOString(), refresh: { running: false } } as UsageAccounts;
  expect(observedLine(usage, now)).toBe("Observed 1 d ago");
  const device = { kind: "browser" as const, name: null, added_at: 0, last_used_at: hoursAgo(30) / 1000, this_device: false };
  expect(deviceText(device, new Date(now)).description).toBe("Last used 1 d ago · Browser");
});

it("counts a file size in units of 1,000 and never rounds a limit up", () => {
  expect([0, 999, 1000, 1700, 99_990, 999_999, 3_100_000, 2.5e9].map(byteSizeText))
    .toEqual(["0 B", "999 B", "1.0 KB", "1.7 KB", "99.9 KB", "999 KB", "3.1 MB", "2.5 GB"]);
  expect(byteSizeText(MAX_ATTACHMENT_BYTES)).toBe("262 MB");
});
