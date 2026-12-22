import { beforeEach, expect, it, vi } from "vitest";

import { homeSharedFor, returnedFromHomeSharing, startHomeSharing } from "../src/desktop/homeSharing";

// Risk: after sharing, the person never sees the iPhone's code, or Cancel opens it again later.
let address: string;
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  address = "http://127.0.0.1:8767";
  vi.stubGlobal("panels", { openHomeSharing: async () => true, storedServerAddress: async () => address });
});

it("opens what the person was adding once, after the home is shared", async () => {
  await startHomeSharing("iphone");
  address = "https://studio.tail0000.ts.net";
  expect(await returnedFromHomeSharing("computer")).toBe(false);
  // The sidebar asks first and opens the Settings list, and the list then opens the code.
  expect(await homeSharedFor("iphone")).toBe(true);
  expect(await returnedFromHomeSharing("iphone")).toBe(true);
  expect(await returnedFromHomeSharing("iphone")).toBe(false);
});

it("opens nothing after Cancel, also when the home is shared later", async () => {
  await startHomeSharing("iphone");
  expect(await homeSharedFor("iphone")).toBe(false);
  address = "https://studio.tail0000.ts.net";
  expect(await returnedFromHomeSharing("iphone")).toBe(false);
});
