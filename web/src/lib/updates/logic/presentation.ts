import type { SidebarCard } from "../../sidebarCards";
import { UPDATE_CONFIRMATION_MS } from "../config";
import type { DesktopUpdateResult } from "../../../../../desktop/src/updates/contracts";
import type { ConnectionStatus } from "../../liveSocket";
import type { MachineUpdateState, UpdateStatus } from "../contracts";
import { update_copy } from "../../../../../server/environments/updates/logic/card";

export type UpdateCardState =
  | "check_unavailable" | "mac_available" | "available" | "refresh_needed"
  | "app_too_old" | "failed" | "unreachable" | "offline" | "machine_failed" | "done";
export type UpdatePresentation = { state: UpdateCardState | null };

export type UpdatePresentationInput = {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  pageIsBehind: boolean;
  covered: boolean;
  macAvailable?: boolean;
  appTooOld?: boolean;
  success: { attemptId: string; currentAt: number | null } | null;
  now: number;
};

const RELEASE_REFUSED = "The newest release cannot be trusted.";

export type UpdateSuccess = UpdatePresentationInput["success"];
export const updateWords = (status: UpdateStatus | undefined) => status?.card?.experience?.copy ?? update_copy;

function machineReady(machine: MachineUpdateState): boolean {
  // For older releases without a build ID, the server checks the reported revision.
  return machine.state === "current" && !machine.changed &&
    (machine.target_build_id === null || machine.build_id === machine.target_build_id);
}

export function updateReady(status: UpdateStatus, attemptId: string | null): boolean {
  const attempt = status.attempt;
  return attempt?.state === "done" && attempt.attempt_id === attemptId &&
    !!status.app_sha && attempt.to_sha === status.app_sha &&
    status.state !== "updating" && status.writes_admitted &&
    status.machines.every(machine => machine.attempt_id !== attemptId || machineReady(machine));
}

export function updateSuccess(
  status: UpdateStatus | undefined, previous: UpdateSuccess, observedAttempt: string | null, now: number, covered = false,
  desktop: DesktopUpdateResult | null = null,
): UpdateSuccess {
  const attempt = status?.attempt;
  if (!status) return previous;
  if (!status.app_sha || attempt?.state !== "done" || attempt.to_sha !== status.app_sha) return null;
  const attemptId = attempt.attempt_id;
  const native = desktop?.attemptId === attemptId ? desktop : null;
  if (native?.completedAt === null) return null;
  if ((covered && (native || observedAttempt === attemptId)) || !updateReady(status, attemptId))
    return { attemptId, currentAt: null };
  if (previous?.attemptId === attemptId)
    return { attemptId, currentAt: Math.max(previous.currentAt ?? now, native?.completedAt ?? 0) };
  if (native) return { attemptId, currentAt: native.completedAt };
  const completed = Date.parse(attempt.completed_at ?? "");
  if (observedAttempt === attemptId) return { attemptId, currentAt: now };
  return Number.isFinite(completed) ? { attemptId, currentAt: completed } : null;
}

export function updateConfirmationUntil(success: UpdateSuccess): number | null {
  return success?.currentAt != null ? success.currentAt + UPDATE_CONFIRMATION_MS : null;
}

export function updatePresentation({ status, connection, pageIsBehind, covered, macAvailable, appTooOld, success, now }: UpdatePresentationInput): UpdatePresentation {
  if (covered) return { state: null };
  if (connection === "offline") return { state: "offline" };
  if (connection === "unreachable") return { state: "unreachable" };
  // An app that its home refuses can never open the newer screens, so a refresh does not help.
  if (appTooOld) return { state: "app_too_old" };
  if (pageIsBehind) return { state: "refresh_needed" };
  if (status?.state === "failed") return { state: "failed" };
  if (status?.state === "updating" && status.attempt?.state === "preparing" && status.writes_admitted)
    return { state: "available" };
  if (machineFailureCard(status)) return { state: "machine_failed" };
  if (status?.state === "available") return { state: "available" };
  if (macAvailable) return { state: "mac_available" };
  const until = updateConfirmationUntil(success);
  if (until !== null && now < until && status && success && updateReady(status, success.attemptId)) return { state: "done" };
  return { state: status?.state === "check_unavailable" ? status.state : null };
}

function machineFailureCard(status: UpdateStatus | undefined) {
  const experience = status?.card?.experience;
  if (experience) return experience.machine_failure;
  const rows = status?.card?.machines.filter(machine => machine.state === "failed" || machine.state === "unavailable") ?? [];
  if (!rows.length) return null;
  return {
    title: `${rows.length === 1 ? rows[0].name : `${rows.length} machines`} didn't update`,
    can_retry: rows.some(machine => machine.can_retry),
  };
}

export function updateCard(id: UpdateCardState, status: UpdateStatus | undefined,
  version?: string | null, busy = false, canUpdateApp = true): SidebarCard {
  if ((id === "available" || id === "failed" || id === "check_unavailable") && !status?.card)
    return updateCard("refresh_needed", status);
  const phase = busy || (id === "available" && status?.state === "updating") ? "running" : "rest";
  const offer = { id, kind: "version", size: "medium", picture: "update", phase, running: "Updating…" } as const;
  const problem = { id, kind: "problem", size: "large", phase } as const;
  switch (id) {
    case "mac_available":
    case "available":
      return { ...offer, title: "Update Regular Staff", line: "Ready now. About a minute.",
        action: "Update", statusAction: id === "mac_available" || status?.card?.action ? "install" : undefined };
    case "app_too_old":
      if (!canUpdateApp) return { ...problem, title: "Open Regular Staff in a browser", line: "This app cannot open the newer screens from your home." };
      return { ...offer, title: "Update Regular Staff", line: "The server needs a newer app.",
        action: "Update", statusAction: "install" };
    case "refresh_needed":
      return { ...offer, title: "Refresh Regular Staff", line: "A new version is ready.",
        action: "Refresh", statusAction: "refresh", running: "Refreshing…" };
    case "unreachable":
    case "offline":
      return { ...problem, picture: "cant-reach", title: id === "offline" ? "This device is offline" : "Can't reach Regular Staff",
        line: "Work waits until it's back.", action: "Try now", statusAction: "reconnect", running: "Trying…",
        done: { title: "Back again", line: "Everything is up to date.", picture: "back-again" } };
    case "done":
      return { ...offer, title: "Updated", phase: "done",
        done: { title: "Updated", line: version ? `Now on ${version}.` : undefined } };
    case "machine_failed":
    case "failed": {
      const machine = id === "machine_failed" ? machineFailureCard(status) : null;
      const failure = updateWords(status).failed;
      const retry = machine ? machine.can_retry : status?.card?.action?.does === "retry";
      return { ...problem, picture: "cant-reach", title: machine?.title ?? failure.card, running: "Updating…",
        // The server adds its reason to the detail of the failed update when it also refuses the newest release.
        line: !machine && !retry && status?.detail !== status?.attempt?.detail ? RELEASE_REFUSED : undefined,
        action: retry ? failure.retry : undefined, statusAction: retry ? machine ? "retry_machines" : "retry" : undefined };
    }
    case "check_unavailable":
      return { id, kind: "notice", size: "slim", title: "Can't check for updates",
        line: status?.detail ? RELEASE_REFUSED : undefined };
  }
}

/** The work that this browser keeps belongs to the old address, so say so before the person goes. */
export function movedServerCard(open: () => void, leftBehind: string | null): SidebarCard {
  return { id: "moved", kind: "problem", size: "large", picture: "cant-reach", title: "Regular Staff moved",
    line: `${leftBehind ? leftBehind + " " : ""}This tab stays open. Copy unsent text from here.`, action: "Open", press: open };
}

/**
 * An update in progress can pause the change signal, so an unread status or a paused page must
 * poll.
 */
export function updateNeedsPolling(status: UpdateStatus | undefined, pressed: boolean, paused: boolean): boolean {
  if (!status || pressed || paused || status.state === "updating") return true;
  if (status.attempt && ["preparing", "installing"].includes(status.attempt.state)) return true;
  return status.machines.some(machine => machine.state === "waiting" || machine.state === "updating" ||
    (machine.attempt_id === status.attempt?.attempt_id && machine.state === "current" && !machineReady(machine)));
}
