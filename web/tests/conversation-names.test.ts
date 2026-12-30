/** Risk: a chat keeps the old name of a Ticket or a Manager after a rename, or a name loads a
 * full page again. Gap: the created-Ticket test replaces the query, so no test joins the rows,
 * their read and the change check. Real rows draw from one real query client here. */
import { QueryClient, QueryClientProvider, QueryObserver, type QueryObserverOptions } from "@tanstack/svelte-query";
import type { Component, Snippet } from "svelte";
import { render } from "svelte/server";
import { expect, it, vi } from "vitest";
import TicketLinkRow from "../src/components/conversation/TicketLinkRow.svelte";
import AgentMessageItem from "../src/components/conversation/items/AgentMessageItem.svelte";
import { queries } from "../src/lib/queryCatalogue";
import { createResourceCoordinator } from "../src/lib/resourceVersions/coordinator";

it("shows the new name of a Ticket and a Manager after a change check, and reads only titles", async () => {
  const titles: Record<string, string> = {
    "/api/tickets/t_1/title": "Old Ticket name",
    "/api/managers/m_1/title": "Old Manager name",
  };
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "http://panels");
    calls.push(url.pathname + (url.searchParams.get("key") ?? ""));
    if (url.pathname === "/api/resource-versions") {
      const keys = JSON.parse(url.searchParams.get("keys")!) as string[];
      return Response.json({ epoch: "one", resources: keys.map((key) => ({ key, revision: titles[key] })) });
    }
    const key = url.searchParams.get("key")!;
    return Response.json({ epoch: "one", key, revision: titles[key], body: { title: titles[key] } });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const draw = <P extends Record<string, unknown>>(row: Component<P>, props: P) => render(QueryClientProvider, { props: {
    client, children: ((renderer: never) => row(renderer, props)) as unknown as Snippet,
  } }).body;
  const message = (kind: "ticket" | "manager", id: string) => draw(AgentMessageItem, {
    direction: "received", principal: { kind, id }, content: [], conversationId: "c",
  });
  const chat = () => [
    message("ticket", "t_1"),
    message("manager", "m_1"),
    draw(TicketLinkRow, { kind: "ticket_created", ticketId: "t_1", title: "First name" }),
  ];
  // Server rendering mounts no observer, so these stand for the rows in an open chat.
  const observers = [queries.ticketTitle("t_1"), queries.managerTitle("m_1")].map((query) =>
    new QueryObserver(client, query as unknown as QueryObserverOptions));
  const stops = observers.map((observer) => observer.subscribe(() => {}));
  const coordinator = createResourceCoordinator(client);
  try {
    await vi.waitFor(() => expect(observers.every((observer) => observer.getCurrentResult().isSuccess)).toBe(true));
    const [ticket, manager, created] = chat();
    expect(ticket).toContain("from Old Ticket name");
    expect(manager).toContain("from Old Manager name");
    expect(created).toContain("Old Ticket name");

    calls.length = 0;
    await coordinator.refresh();
    expect(calls).toEqual(["/api/resource-versions"]);

    titles["/api/tickets/t_1/title"] = "New Ticket name";
    titles["/api/managers/m_1/title"] = "New Manager name";
    await coordinator.refresh();
    const [renamedTicket, renamedManager, renamedCreated] = chat();
    expect(renamedTicket).toContain("from New Ticket name");
    expect(renamedManager).toContain("from New Manager name");
    expect(renamedCreated).toContain("New Ticket name");
  } finally {
    stops.forEach((stop) => stop());
    coordinator.stop();
    client.clear();
  }
});
