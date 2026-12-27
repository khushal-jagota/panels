import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

// Risk: the fonts take the network before the first screen has its data, or a visit never gets them.
it("asks for no font before the first screen of a first visit, and always asks in the end", async () => {
  vi.useFakeTimers();
  const kept = new Map<string, string>();
  let offline = false;
  const visit = async () => {
    vi.resetModules();
    const asked: string[] = [];
    const root = new Set<string>();
    const face = (name: string) => ({ load: async () => { asked.push(name); if (offline) throw new Error("No network"); } });
    vi.stubGlobal("location", { protocol: "https:" });
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
    vi.stubGlobal("document", {
      fonts: [face("text"), face("code"), face("bold code")],
      documentElement: { toggleAttribute: (name: string) => root.add(name), removeAttribute: (name: string) => root.delete(name) },
    });
    const { holdFonts, loadFonts } = await import("../src/lib/laterFonts");
    holdFonts();
    return { asked, loadFonts, held: () => root.has("data-fonts-later") };
  };

  offline = true;
  const cut = await visit();
  expect(cut.held()).toBe(true);
  expect(cut.asked).toEqual([]);
  cut.loadFonts();
  await vi.advanceTimersByTimeAsync(0);
  expect(cut.held()).toBe(false);
  expect(cut.asked).toEqual(["text"]);

  // The files did not come, so the next visit waits again. Its home never answers.
  offline = false;
  const silent = await visit();
  expect(silent.held()).toBe(true);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(silent.held()).toBe(false);
  expect(silent.asked).toEqual(["text", "code", "bold code"]);

  // The browser has the files now, so they draw at once.
  expect((await visit()).held()).toBe(false);
});
