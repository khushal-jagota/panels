import type { PageMenuEntry } from "../contracts";

export function ticketMenuGroups(ticket: {
  terminal: boolean;
  backlogged: boolean;
  busy: boolean;
  machineName: string;
  startingBranch: string | null;
  /** Null while self-improving staff is hidden. */
  withoutMemory: boolean | null;
}, actions: {
  setBacklogged: (backlogged: boolean) => void;
  moveMachine: () => void;
  saveStartingBranch: (branch: string) => void;
  setWithoutMemory: (withoutMemory: boolean) => void;
  recheckCleanup: () => void;
  deleteTicket: () => void;
}): PageMenuEntry[][] {
  const open: PageMenuEntry[] = ticket.terminal ? [] : [
    { id: "backlog", label: ticket.backlogged ? "Resume" : "Save for later", disabled: ticket.busy,
      run: () => actions.setBacklogged(!ticket.backlogged) },
    { id: "move", label: "Move machine…", value: ticket.machineName, run: actions.moveMachine },
    ...(ticket.withoutMemory === null ? [] : [{ id: "memory", label: "Use the memory", value: ticket.withoutMemory ? "Off" : "On", disabled: ticket.busy,
      run: () => actions.setWithoutMemory(!ticket.withoutMemory) }])
  ];
  const branch = ticket.startingBranch ?? "";
  return [
    [...open, { id: "starting-branch", label: "Starting branch", value: branch || "Project default",
      field: { value: branch, placeholder: "Project default", save: actions.saveStartingBranch } }],
    [{ id: "cleanup", label: "Recheck cleanup", disabled: ticket.busy, run: actions.recheckCleanup }],
    [{ id: "delete", label: "Delete task…", disabled: ticket.busy, destructive: true, run: actions.deleteTicket }]
  ];
}
