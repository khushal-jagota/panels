// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "../src/lib/queryClient";
import { tellDeviceZone } from "../src/lib/dates/deviceZone";

vi.mock("../src/lib/changeStream", () => ({ reconcileResources: () => Promise.resolve() }));

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); queryClient.clear(); });

// Risk: an open window that nobody uses takes the zone back from the device in the person's hand.
it("tells the zone of the device that a person used last, and is silent while nobody uses it", async () => {
  vi.useFakeTimers();
  let zone = "Africa/Cairo", home: string | null = null, told = 0;
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () { return { resolvedOptions: () => ({ timeZone: zone }) } as Intl.DateTimeFormat; });
  vi.stubGlobal("fetch", vi.fn(async (_path: unknown, options?: RequestInit) => {
    if (options?.method === "PUT") { told += 1; home = JSON.parse(String(options.body)).time_zone; }
    return new Response(JSON.stringify({ first_day: "monday", hours: 24, time_zone: null, device_time_zone: home }), { headers: { "content-type": "application/json" } });
  }));
  const press = async () => { window.dispatchEvent(new Event("keydown")); await vi.advanceTimersByTimeAsync(50); };
  const stop = tellDeviceZone();

  await press(); await press();
  expect([home, told]).toEqual(["Africa/Cairo", 1]);
  home = "Asia/Tokyo"; // Another device.
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(home).toBe("Asia/Tokyo");
  await press();
  expect(home).toBe("Africa/Cairo");
  zone = "America/Lima";
  await press();
  expect([home, told]).toEqual(["America/Lima", 3]);
  stop();
});
