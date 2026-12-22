import { SERVER_MOVE_ACTIVE_PHASES, type Machine, type ServerMoveView } from "../contracts";

export function serverMoveActive(move: ServerMoveView | null | undefined): boolean {
  return Boolean(move && SERVER_MOVE_ACTIVE_PHASES.has(move.phase));
}

export function canMoveServerTo(machine: Machine, move: ServerMoveView | null | undefined): boolean {
  return !machine.is_home && machine.available && !serverMoveActive(move);
}

export function serverMovePhaseText(move: ServerMoveView): string {
  switch (move.phase) {
    case "preparing": return "Getting the server package";
    case "copying": return "Copying the server's state";
    case "paused": return "Paused: checking the new server";
    case "committing": return "Switching";
    case "moved": return `Moved to ${move.server_url}${move.note ? `. ${move.note}` : ""}`;
    case "failed": return `The move failed: ${move.failure ?? "no reason was given."}`;
  }
}
