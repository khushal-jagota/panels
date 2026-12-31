import { retryAllowed, retryDeadline } from "../../../../desktop/src/updates/retry";
import { updateApp } from "../../desktop/computer";
import { replaceWindowURL } from "../pageMove/visit";
import { onDeviceClock } from "../serverClock";
import type { ConnectionStatus } from "../../lib/liveSocket";
import type { ServerUpdateStep } from "../../../../server/environments/updates/view_contracts";
import { UPDATE_DONE_HOLD_MS } from "./config";
import type { UpdateAttemptView, UpdateStatus } from "./contracts";
import { updateReady, updateWords, type UpdateSuccess } from "./logic/presentation";
import type { UpdatePauseReason } from "./writePause";

export type UpdateStep = ServerUpdateStep | "machines" | "mac" | "waiting";

export const UPDATE_STEP_WORDS: Record<UpdateStep, string> = {
  backup: "Saving a backup",
  starting: "Starting the update",
  pausing: "Pausing work",
  restarting: "Restarting the server",
  machines: "Updating machines",
  mac: `Restarting the ${updateApp}`,
  waiting: "Waiting for the server",
};

export type UpdateCoverView = {
  desktopDone?: boolean;
  phase: "updating" | "late" | "done" | "failed" | "settled";
  title: string;
  lead: string;
  pendingLead?: boolean;
  detail?: string | null;
  step?: UpdateStep | null;
  startedAt?: number | null;
  retry?: string;
  retryUntil?: number;
  continue?: string;
};

type Progress = {
  deadlineAt: string | null;
  view: UpdateCoverView;
  startedAt?: number | null;
  step?: UpdateStep | null;
  doneAt?: number | null;
};
export type UpdateSession = {
  progress: Progress | null;
  observedAttempt: string | null;
  success: UpdateSuccess;
  continued: string | null;
  retryWait?: { attempt: string; until: number };
};
const empty: UpdateSession = { progress: null, observedAttempt: null, success: null, continued: null };

function sessionKey(): string {
  const server = document.querySelector<HTMLMetaElement>('meta[name="panels-server-address"]')?.content || location.origin;
  return "panels.update-experience:" + server;
}

export function readUpdateSession(): UpdateSession {
  try { return JSON.parse(sessionStorage.getItem(sessionKey()) ?? "null") ?? empty; }
  catch { return empty; }
}

export function saveUpdateSession(value: UpdateSession): void {
  try { sessionStorage.setItem(sessionKey(), JSON.stringify(value)); }
  catch {}
}

/** The Mac app reopens a finished update with the query parameter updated set to its version. */
export function takeDesktopUpdateDone(now: number): void {
  const url = new URL(location.href);
  const version = url.searchParams.get("updated");
  if (version === null) return;
  url.searchParams.delete("updated");
  replaceWindowURL(url);
  const words = updateWords(undefined);
  const view: UpdateCoverView = { phase: "done", desktopDone: true, ...words.done!, detail: version ? `Version ${version}` : null };
  saveUpdateSession({ ...readUpdateSession(), progress: { deadlineAt: null, view, doneAt: now } });
}

/** The progress a page starts covered by. A done hold that has ended covers nothing. */
export function startingUpdateProgress(session: UpdateSession, now: number): Progress | null {
  const progress = session.progress;
  if (progress?.doneAt == null) return progress;
  if (now >= progress.doneAt + UPDATE_DONE_HOLD_MS) return null;
  if (progress.view.desktopDone) return progress;
  // A reload can restore a success from an earlier page before the latest status arrives.
  return { ...progress, view: { phase: "updating", ...updateWords(undefined).updating, step: "waiting" } };
}

export function stepWhileAway(last: UpdateStep | null | undefined): UpdateStep {
  return last === "starting" || last === "pausing" || last === "restarting" ? "restarting" : "waiting";
}

export function updateCoverView({
  status, connection, starting, accepted, pause, behind, session, now, pressedAt = null,
}: {
  status: UpdateStatus | undefined;
  connection: ConnectionStatus;
  starting: boolean;
  accepted: UpdateAttemptView | null;
  pause: UpdatePauseReason | null;
  behind: boolean;
  session: UpdateSession;
  now: number;
  pressedAt?: number | null;
}): UpdateCoverView | null {
  if (pause === "move") return null;
  const words = updateWords(status);
  const attempt = status?.attempt;
  if (attempt?.state === "preparing" && status?.writes_admitted === true &&
    connection === "connected" && !pause && !behind) return null;
  const knownFailure = attempt?.state === "failed" &&
    (status?.state === "failed" || session.observedAttempt === attempt.attempt_id || session.retryWait?.attempt === attempt.attempt_id);
  if (status && !starting && knownFailure && session.continued !== attempt.attempt_id) {
    const failure = status.card?.experience?.failure;
    const previous = session.retryWait?.attempt === attempt.attempt_id ? session.retryWait.until : undefined;
    const retryUntil = retryDeadline(status, previous, now);
    const waiting = retryUntil > now;
    return {
      phase: "failed", title: words.failed.title,
      lead: failure?.previous_version_available || waiting ? words.failed.restored : words.failed.not_restored ?? "",
      pendingLead: waiting && !failure?.previous_version_available,
      detail: failure?.detail ?? attempt.detail,
      retryUntil,
      retry: waiting || retryAllowed(status) ? words.failed.retry : undefined,
      continue: waiting || status.writes_admitted !== false ? words.failed.continue : undefined,
    };
  }
  const progress = session.progress;
  if (progress?.doneAt != null) {
    const held = startingUpdateProgress(session, now);
    if (!held || !status || held.view.desktopDone) return held?.view ?? null;
  }
  const reconnecting = connection === "offline" || connection === "unreachable";
  // Once the page is usable, a late or failed machine belongs in the sidebar. A cover
  // would hide its retry button and could wait forever for an absent machine.
  if (progress && status && !starting && !behind && connection === "connected" && !pause &&
    updateReady(status, accepted?.attempt_id ?? session.observedAttempt) && words.done)
    return { phase: "done", ...words.done };
  const replacing = progress && (!status || pause === "screens" || behind ||
    (connection !== "connected" && attempt?.state === "done"));
  if (!starting && status?.state !== "updating" && (pause !== "update" || knownFailure) && !replacing)
    return null;
  const deadline = Date.parse(status?.deadline_at ?? accepted?.deadline_at ?? progress?.deadlineAt ?? "");
  const phase = reconnecting && Number.isFinite(deadline) && now >= deadline ? "late" : "updating";
  const running = attempt?.state === "preparing" || attempt?.state === "installing";
  const named = running && !reconnecting ? attempt.step ?? null : null;
  const step = named ?? (reconnecting || !status || progress?.step === "starting" || progress?.step === "pausing" || progress?.step === "restarting"
    ? stepWhileAway(progress?.step) : progress?.step ?? null);
  const serverStart = Date.parse((running ? attempt.started_at : null) ?? accepted?.started_at ?? "");
  const startedAt = progress?.startedAt ?? pressedAt ??
    (Number.isFinite(serverStart) ? onDeviceClock(serverStart) : now);
  if (!status && progress?.view.phase === phase) return { ...progress.view, step, startedAt };
  return { phase, ...words[phase], step, startedAt };
}
