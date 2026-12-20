import type { PageMenuEntry } from "../contracts";

/** The Ticket's menu. A done or cancelled Ticket keeps what it can still do. */
export function ticketMenuGroups(ticket: {
  terminal: boolean;
  backlogged: boolean;
  busy: boolean;
  machineName: string;
  startingBranch: string | null;
}, actions: {
  setBacklogged: (backlogged: boolean) => void;
  moveMachine: () => void;
  saveStartingBranch: (branch: string) => void;
  recheckCleanup: () => void;
  deleteTicket: () => void;
}): PageMenuEntry[][] {
  const open: PageMenuEntry[] = ticket.terminal ? [] : [
    { id: "backlog", label: ticket.backlogged ? "Resume ticket" : "Backlog ticket", disabled: ticket.busy,
      run: () => actions.setBacklogged(!ticket.backlogged) },
    { id: "move", label: "Move machine…", value: ticket.machineName, run: actions.moveMachine }
  ];
  const branch = ticket.startingBranch ?? "";
  return [
    [...open, { id: "starting-branch", label: "Starting branch", value: branch || "Project default",
      field: { value: branch, placeholder: "Project default", save: actions.saveStartingBranch } }],
    [{ id: "cleanup", label: "Recheck Worker cleanup", disabled: ticket.busy, run: actions.recheckCleanup }],
    [{ id: "delete", label: "Delete ticket…", disabled: ticket.busy, destructive: true, run: actions.deleteTicket }]
  ];
}
