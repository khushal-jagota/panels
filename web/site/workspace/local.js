import { backend } from "./models";

// The app also preloads details on hover. Only embedded artwork leaves the local adapter.
const read = window.fetch.bind(window);
window.fetch = async (url, options) => {
  if (String(url).startsWith("data:")) return read(url, options);
  if (String(url).includes("/api/artifact-catalog/"))
    return Response.json({ files: 0, entries: [], total: 0, offset: 0, directory: "", revision: "1" });
  if (String(url).includes("/api/conversation/backends?")) {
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
