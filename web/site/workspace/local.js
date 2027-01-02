import { queries } from "../../src/lib/queryCatalogue";
import { queryClient } from "../../src/lib/queryClient";
import { coding } from "./settings";
import { CODING_PACKAGE } from "../../../server/packages/coding/package";
import { backends } from "./models";

// The room already serves the drawing files for the avatar editor. Ask only when it opens.
let room;
export function connectRoom(port) {
  room = port;
}

const read = window.fetch.bind(window);
window.fetch = async (url, options) => {
  if (String(url).startsWith("data:")) return read(url, options);
  if (String(url).includes("/api/artifact-catalog/"))
    return Response.json({ files: 0, entries: [], total: 0, offset: 0, directory: "", revision: "1" });
  const { pathname, searchParams } = new URL(url, location.href);
  if (room && pathname.endsWith(".felt")) {
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve) => {
      port1.onmessage = ({ data }) => {
        port1.close();
        resolve(new Response(data, { status: data ? 200 : 404 }));
      };
      room.postMessage(pathname.split("/").pop(), [port2]);
    });
  }
  // The app warms pages again after ten seconds. Serve the same local records
  // on a second read, so a failed refresh cannot dismiss the sidebar menu.
  if (pathname === "/api/cloud-computers") return Response.json({ on: false, computers: [] });
  if (/^\/api\/managers\/[^/]+\/page$/.test(pathname)) return Response.json({ page: null, page_revision: 0 });
  const manager = pathname.match(/^\/api\/managers\/([^/]+)\/conversation\/start-values$/);
  if (manager)
    return Response.json(
      queryClient.getQueryData(queries.managerConversationStartValues(manager[1]).queryKey).body,
    );
  if (pathname === "/api/resource-versions") {
    const keys = JSON.parse(searchParams.get("keys"));
    return Response.json({ epoch: "sample", resources: keys.map((key) => ({ key, revision: "1" })) });
  }
  if (pathname === "/api/packages")
    return Response.json(queryClient.getQueryData(queries.packages().queryKey).body);
  if (pathname === "/api/managers/chief/conversation") return Response.json({ conversation_id: null });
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
  if (pathname === "/api/resource-body" && key) {
    const record = queryClient
      .getQueryCache()
      .find({ predicate: (query) => query.meta?.resourceKey === key });
    if (record?.state.data)
      return Response.json({ key, epoch: "sample", revision: "1", body: record.state.data.body });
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
    if (!searchParams.has("versioned")) return Response.json({ backends });
    const id = options?.body && JSON.parse(options.body).ticket_id;
    return Response.json({
      key: "/api/conversation/backends" + (id ? "?ticket_id=" + id : ""),
      body: { backends },
      epoch: "sample",
      revision: "1",
    });
  }
  return new Response("{}", { status: 404 });
};
