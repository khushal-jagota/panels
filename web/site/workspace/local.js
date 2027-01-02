import { coding } from "./settings";
import { CODING_PACKAGE } from "../../../server/packages/coding/package";
import { backend } from "./models";

// The app also preloads details on hover. Only embedded artwork leaves the local adapter.
const read = window.fetch.bind(window);
window.fetch = async (url, options) => {
  if (String(url).startsWith("data:")) return read(url, options);
  if (String(url).includes("/api/artifact-catalog/"))
    return Response.json({ files: 0, entries: [], total: 0, offset: 0, directory: "", revision: "1" });
  const { pathname, searchParams } = new URL(url, location.href);
  if (pathname === "/api/packages/coding") return Response.json({ ...coding, package: CODING_PACKAGE });
  if (pathname.startsWith("/api/sidebar/stories/")) return Response.json({});
  const key = searchParams.get("key");
  if (pathname === "/api/resource-body" && key?.startsWith("/api/conversation/usage/recorded?")) {
    const summary = {
      readAt: new Date().toISOString(),
      sources: [],
      buckets: [],
      scanDurationMs: 0,
      pricing: { status: "unavailable", knownModels: 0 },
    };
    return Response.json({
      key,
      epoch: "sample",
      revision: "1",
      body: { held: true, summary, machines: [] },
    });
  }
  if (pathname.startsWith("/api/conversation/usage/")) return Response.json({});
  if (pathname === "/api/personal-skills") return Response.json({ mine: [], found: [], away: [] });
  if (pathname === "/api/personal-skills/delivery") return Response.json([]);
  if (pathname === "/api/connections/found")
    return Response.json({
      items: [],
      away: [],
      unreadable: [],
      waiting: [],
      account_notices: [],
      old_copies: [],
    });
  if (pathname === "/api/machines/home-address") return Response.json({ home_address: null });
  if (pathname.startsWith("/api/vps-metrics/"))
    return Response.json({
      sequence: null,
      sample: null,
      collection: { last_sample_at: null, availability: "unavailable" },
      coverage: {},
      processes: [],
      points: [],
      next_offset: null,
    });
  if (pathname === "/api/conversation/backends") {
    if (!searchParams.has("versioned")) return Response.json({ backends: [backend] });
    const id = options?.body && JSON.parse(options.body).ticket_id;
    return Response.json({
      key: "/api/conversation/backends" + (id ? "?ticket_id=" + id : ""),
      body: { backends: [backend] },
      epoch: "sample",
      revision: "1",
    });
  }
  return new Response("{}", { status: 404 });
};
