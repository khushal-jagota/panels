import { isRemovedHere } from "../deviceRemoval";
import { installedOnPhone } from "./isInstalled";

// server/notifications/service-worker.js reads this copy. It never writes one.
const CACHE = "panels-saved-start";
const LOCK = "panels-saved-start";
const AT_ONCE = 6;
const ANSWER_MS = 10_000;

const releaseOf = (page: Document) => page.querySelector<HTMLMetaElement>('meta[name="panels-app-sha"]')?.content || null;

/** This page came from the saved copy, because the server did not answer. */
export const startedFromSaved = typeof document !== "undefined" && document.querySelector?.('meta[name="panels-saved-start"]') != null;

const canSave = () => installedOnPhone() && "caches" in window && "locks" in navigator;

async function read(path: string, cache: RequestCache, limit?: number): Promise<Response> {
  const response = await fetch(path, { cache, signal: limit ? AbortSignal.timeout(limit) : undefined });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response;
}

async function savedRelease(): Promise<string | null> {
  const page = await caches.match("/", { cacheName: CACHE });
  return page ? releaseOf(new DOMParser().parseFromString(await page.text(), "text/html")) : null;
}

/** These two files have no release in their name, so the saved page asks for them by the names of its copies. */
function savedPage(html: string): string {
  return html.replace(/"(\/assets\/(?:tokens|app)\.css)"/g, '"$1?saved-start"').replace("</head>", '<meta name="panels-saved-start"></head>');
}

/** Saves the release of this page. The page itself goes in last, so a copy that is not whole never starts. */
export async function keepStart(): Promise<void> {
  const release = releaseOf(document);
  if (!release || !canSave()) return;
  const cache = await navigator.locks.request(LOCK, async () => {
    if (isRemovedHere() || await savedRelease() === release) return null;
    await caches.delete(CACHE);
    return caches.open(CACHE);
  });
  if (!cache) return;
  const html = await (await read("/", "no-store")).text();
  if (releaseOf(new DOMParser().parseFromString(html, "text/html")) !== release) return;
  const paths = await (await read("/_app/start-files.json", "no-store")).json() as string[];
  const save = async () => {
    for (let path = paths.pop(); path; path = paths.pop()) {
      // A file under /_app/ has its content in its name.
      const file = await read(path, path.startsWith("/_app/") ? "default" : "no-store");
      await cache.put(path.endsWith(".css") && !path.startsWith("/_app/") ? `${path}?saved-start` : path, file);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, save));
  await navigator.locks.request(LOCK, async () => {
    // Another window can have deleted the copy. Then this page goes into a cache that nobody can open.
    const { app_sha } = await (await read("/api/meta", "no-store", ANSWER_MS)).json() as { app_sha?: unknown };
    if (app_sha === release && !isRemovedHere()) await cache.put("/", new Response(savedPage(html), { headers: { "content-type": "text/html; charset=utf-8" } }));
  });
}

/** Call when the server has another release, and wait for it before a reload. */
export async function forgetStart(): Promise<void> {
  if (canSave()) await navigator.locks.request(LOCK, async () => { await caches.delete(CACHE); });
}
