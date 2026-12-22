import { expect, it, vi } from "vitest";

import { homeSharedFor, returnedFromHomeSharing, startHomeSharing } from "../src/desktop/homeSharing";

// Risk: after sharing, the person never sees the iPhone's code, or Cancel opens it again later.
it("opens what the person was adding once after the home is shared, and nothing after Cancel", async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  const local = "http://127.0.0.1:8767", shared = "https://studio.tail0000.ts.net";
  let address = local;
  vi.stubGlobal("panels", { openHomeSharing: async () => true, storedServerAddress: async () => address });

  await startHomeSharing("iphone");
  address = shared;
  expect(await returnedFromHomeSharing("computer")).toBe(false);
  // The sidebar asks first and opens the Settings list, and the list then opens the code.
  expect(await homeSharedFor("iphone")).toBe(true);
  expect(await returnedFromHomeSharing("iphone")).toBe(true);
  expect(await returnedFromHomeSharing("iphone")).toBe(false);

  // After Cancel nothing opens, also when the home is shared later.
  address = local;
  await startHomeSharing("iphone");
  expect(await homeSharedFor("iphone")).toBe(false);
  address = shared;
  expect(await returnedFromHomeSharing("iphone")).toBe(false);
});
