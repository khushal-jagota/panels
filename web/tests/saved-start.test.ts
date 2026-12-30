import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/lib/phone/isInstalled", () => ({ installedOnPhone: () => true }));
vi.mock("../src/lib/deviceRemoval", () => ({ isRemovedHere: () => false }));

afterEach(() => vi.unstubAllGlobals());

// Risk: a save that meets an update keeps files of two releases, or brings a release back that another window deleted.
it("keeps a release for a start with no server only if the server still has it at the end", async () => {
  let stored = new Map<string, Map<string, string>>();
  let release = "old";
  let during = () => {};
  const page = (sha: string) => `<head><link href="/assets/app.css">${sha}</head>`;
  const open = (name: string) => {
    const files = stored.get(name) ?? new Map<string, string>();
    stored.set(name, files);
    return { put: async (path: string, response: Response) => { files.set(path, await response.text()); } };
  };
  const shown = (sha: string) => ({ querySelector: (name: string) => name.includes("app-sha") ? { content: sha } : null });
  vi.stubGlobal("window", { caches: true });
  vi.stubGlobal("document", shown("old"));
  vi.stubGlobal("DOMParser", class { parseFromString = (html: string) => shown(html.includes("new") ? "new" : "old"); });
  vi.stubGlobal("caches", {
    open: async (name: string) => open(name),
    delete: async (name: string) => stored.delete(name),
    match: async (path: string, { cacheName }: { cacheName: string }) => {
      const file = stored.get(cacheName)?.get(path);
      return file === undefined ? undefined : new Response(file);
    },
  });
  vi.stubGlobal("navigator", { locks: { request: (_name: string, act: () => Promise<unknown>) => act() } });
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/") return new Response(page(release));
    if (path === "/api/meta") return Response.json({ app_sha: release });
    if (path.endsWith("start-files.json")) return Response.json(["/_app/assets/main-1.js", "/assets/app.css"]);
    during();
    return new Response(`${path} of ${release}`);
  });
  const { keepStart, forgetStart } = await import("../src/lib/phone/savedStart");
  const start = () => stored.get("panels-saved-start")?.get("/");

  during = () => { release = "new"; };
  await keepStart();
  expect(start()).toBeUndefined();

  release = "old";
  during = () => { stored = new Map(); };
  await keepStart();
  expect(start()).toBeUndefined();

  during = () => {};
  await keepStart();
  expect(start()).toContain('"/assets/app.css?saved-start"');
  expect([...stored.get("panels-saved-start")!.keys()]).toEqual(["/assets/app.css?saved-start", "/_app/assets/main-1.js", "/"]);
  await forgetStart();
  expect(start()).toBeUndefined();
});
