import { updateApp } from "./computer";
import type { DesktopUpdateView } from "../../../desktop/src/updates/contracts";
import { stepWhileAway, type UpdateCoverView } from "../lib/updates/cover";
import { updateWords } from "../lib/updates/logic/presentation";

export function desktopUpdateCover(native: DesktopUpdateView | undefined, error: string | null, version: string | null = null): UpdateCoverView | null {
  const words = updateWords(native?.status ?? undefined);
  switch (native?.phase) {
    case undefined:
    case "offer":
      return null;
    case "running":
    case "late": {
      // Just after confirm the status can hold the earlier attempt, and older servers name no
      // step, so the update starts with the backup.
      const attempt = native.status?.attempt;
      const named = attempt?.step ?? (attempt?.state === "installing" ? "restarting" : "backup");
      const step = native.step !== "server" ? native.step : native.serverAnswers ? named : stepWhileAway(named);
      return { phase: native.phase === "late" ? "late" : "updating", ...words[native.phase === "late" ? "late" : "updating"],
        step, startedAt: native.startedAt };
    }
    case "done":
      return { phase: "done", ...(words.done ?? { title: "Updated.", lead: "Opening Regular Staff." }),
        detail: version ? `Version ${version}` : null };
    case "check_issue":
      if (native.status?.state === "not_checked" || (native.status?.state === "check_unavailable" && !native.status.detail)) {
        return {
          phase: "failed", title: native.retry ? "Regular Staff cannot check for updates right now." : "The home could not check for updates.",
          lead: "Your work is safe.", detail: "Regular Staff will check again automatically.",
          retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
        };
      }
      return {
        phase: native.status?.state === "updating" && !native.retry ? "settled" : "failed",
        title: "Check for Updates", lead: native.detail,
        retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
      };
    case "failed": {
      const waiting = (native.retryUntil ?? 0) > Date.now();
      return {
        phase: "failed", title: native.mac ? `The ${updateApp} did not update` : words.failed.title,
        pendingLead: waiting && !native.restored,
        lead: native.restored || waiting ? "Your work is safe. You can keep working in the previous version." : native.status?.attempt?.state === "failed" ? words.failed.not_restored ?? "" : "",
        detail: native.detail, retryUntil: native.retryUntil,
        retry: native.retry || waiting ? words.failed.retry : undefined,
        continue: words.failed.continue,
      };
    }
    case "unavailable":
      return {
        phase: error ? "failed" : "settled", title: error ? words.failed.title : "No update available",
        lead: "", detail: error,
        continue: words.failed.continue,
      };
  }
}
