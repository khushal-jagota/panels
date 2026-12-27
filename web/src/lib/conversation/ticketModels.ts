import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import type { ConversationStartValues } from "./wire";
import type { TicketDetail } from "../types";

/** Reads the models that can run in the folder of a Ticket. The folder comes first. */
export function ticketModels(ticket: () => Pick<TicketDetail, "id" | "machine_id" | "locale">) {
  return (refresh = false) => {
    const { id, machine_id, locale } = ticket();
    const folder = queryClient.getQueryData<{ body: ConversationStartValues }>(queries.ticketConversationStartValues(id).queryKey)?.body;
    const following = queries.ticketBackends(id, machine_id, locale, folder, refresh);
    if (folder?.workspace_folder !== undefined) return following;
    return {...following, queryKey: [...following.queryKey, "without-workspace"] as unknown as typeof following.queryKey, meta: {}, enabled: true,
      queryFn: async () => {
        const read = await queryClient.fetchQuery({...queries.ticketConversationStartValues(id), ...(refresh && { staleTime: 0 }), retry: false}).catch(() => undefined);
        if (read === undefined) throw new Error("Could not read the model.");
        return queryClient.fetchQuery(queries.ticketBackends(id, machine_id, locale, read.body));
      }};
  };
}
