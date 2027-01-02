import { queries } from "./lib/queryCatalogue";
import { describeInNotebook, notebookScreens } from "./lib/notebook";
import { handInThings, type ThingState } from "./lib/things";

/** Each part of the app hands in here what it shows for its kind of thing. */
handInThings({
  screens: {
    event: { no: "The calendar is not built yet" },
    ticket: { no: "A Ticket opens on its own page" },
    ...notebookScreens,
  },
  // Only a Ticket and the notebook can be asked for today. The call of Things for a window then answers for each kind.
  describe: ({ kind, id }) => kind === "ticket"
    ? { ...queries.workspaceTicket(id), select: (read): ThingState => ({ is: "there", name: read.body.title, line: read.body.stage }) }
    : kind in notebookScreens ? describeInNotebook({ kind, id }) : { queryKey: ["thing", kind, id], queryFn: (): ThingState => ({ is: "gone" }) },
});
