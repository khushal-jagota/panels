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
      return {
        phase: native.status?.state === "updating" && !native.retry ? "settled" : "failed",
        title: "Check for Updates", lead: native.detail,
        retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
      };
    case "failed":
      return {
        phase: "failed", title: native.mac ? `The ${updateApp} did not update` : words.failed.title,
        lead: native.restored ? words.failed.restored : native.status?.attempt?.state === "failed" ? words.failed.not_restored ?? "" : "",
        detail: native.detail, retry: native.retry ? words.failed.retry : undefined, continue: words.failed.continue,
      };
    case "unavailable":
      return {
        phase: error ? "failed" : "settled", title: error ? words.failed.title : "No update available",
        lead: "", detail: error,
        continue: words.failed.continue,
      };
  }
}
