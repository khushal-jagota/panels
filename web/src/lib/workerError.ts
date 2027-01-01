import { CHIEF_LABEL } from "../../../server/shared/identity.ts";
/**
 * What the Ticket page's red line says about a Worker whose step errored, in plain words. The
 * stored reason is for the record and the Boss's alert; the page never shows it as it is.
 */
import type { UnresolvedDecisionFeedback } from "./ticketWorkspace/contracts";
import { turnFailureSentence, usageLimit } from "./conversation/transcript";

/** The body of the restart request. */
export type RestartRequest = { rerun_command?: true } | {
  employee_backend: string; employee_launch_model: string; employee_launch_reasoning_effort: string | null; employee_account_id: string;
};

export type WorkerErrorWords = {
  line: string;
  body: string[];
  warn: string | null;
  action?: string;
  /** The task can start only on an account of the menu here. */
  choosesAccount?: true;
  /** The button that tries again: a Worker restarts, and a command reruns. The request says which
   *  one the button named, so a late press of Rerun cannot restart the Worker of the next stage. */
  retry: { label: string; busyLabel: string; request: RestartRequest };
  /** The last lines that a failed command wrote. */
  ends?: string;
  /** The file that keeps the rest: the command's log or output, or its run record. */
  link?: { label: string; href: string };
};

export const MAY_RECEIVE_TWICE = "Restart and retry sends it again, so the task may receive it twice.";

export function decisionPhrase(feedback: readonly UnresolvedDecisionFeedback[]): string {
  if (feedback.length > 1) return `${feedback.length} decisions`;
  const note = feedback[0];
  if (!note?.decision || !note.field_label) return "the latest decision";
  const whose = note.decided_by?.kind === "chief" ? `${CHIEF_LABEL}’s`
    : note.decided_by?.kind === "owner" ? "your"
    : `${note.decided_by_label ?? "A Manager"}’s`;
  return `${whose} ${note.decision === "approve" ? "approval" : "send-back"} of ${note.field_label}`;
}

const RESTART: WorkerErrorWords["retry"] = { label: "Restart and retry", busyLabel: "Restarting…", request: {} };
const RERUN: WorkerErrorWords["retry"] = { label: "Rerun", busyLabel: "Rerunning…", request: { rerun_command: true } };

/** What a person can cure, from the sentences of `server/ticket_workspaces/start_failures.ts`:
 *  the first sentence is the red line, and the cure goes under it. The fixed agent failures of
 *  `server/conversation/backends/safe_failures.ts` name their own cure. */
function startCure(cause: string, detail: string): Pick<WorkerErrorWords, "line" | "body" | "action" | "choosesAccount"> | null {
  if (["output_line_limit", "resume_option_unsupported", "mac_folder_refused"].includes(cause))
    return { line: "This task couldn’t start.", body: [detail] };
  if (cause === "account_removed")
    return { line: detail, body: ["Choose another account, then press Restart and retry."] };
  if (cause === "account_not_in_cloud") {
    const [, line = detail, choose = "Choose another account"] = /^(.*?"\.) (Choose the account "[^"\n]+")/.exec(detail) ?? [];
    return { line, body: [`${choose} here, then press Restart and retry.`], choosesAccount: true };
  }
  if (cause === "account_not_signed_in" || cause === "machine_code_old")
    return { line: detail, body: ["This task couldn’t start."] };
  // A machine's own name can hold a full stop.
  const [, line = detail, rest = ""] = /^(.*?\.)(?: (The Worker could not get .*))?$/s.exec(detail) ?? [];
  if (cause === "git_missing")
    return { line, body: ["This task couldn’t start. Install Git there, then press Restart and retry."] };
  if (cause === "github_not_connected")
    return { line, body: [rest.replace("The Worker", "This task")], action: "Connect GitHub" };
  if (cause === "github_no_access")
    return { line, body: ["Get access to it on GitHub, then press Restart and retry."] };
  return null;
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A command stage's error is its command's own. The server's reason says how the run ended, then
 *  its last lines, then the served path of the file that keeps the rest (`receive_command_result`). */
const COMMAND_REASON = /^(.*?)\. (?:Its (?:log|output) ends:\n(.*)\n)?(Log|Output|Run record): (\/files\/\S+)$/s;
export function commandErrorWords(reason: string): WorkerErrorWords {
  const [, said = reason, ends, label, href] = COMMAND_REASON.exec(reason) ?? [];
  return { line: "The command failed.", body: [`${capitalized(said)}.`], warn: null, retry: RERUN,
    ...(ends ? { ends } : {}), ...(label && href ? { link: { label, href } } : {}) };
}

export function workerErrorWords(
  reason: string,
  feedback: readonly UnresolvedDecisionFeedback[],
  machine: string,
  errorDetail?: string | null,
): WorkerErrorWords {
  const stuck = feedback.length > 0 ? decisionPhrase(feedback) : null;
  const recovery = /^Recovery delivery is uncertain\.(?: (.*))?$/s.exec(reason);
  // A cause that the page names keeps its own words. Any other text can hold an identifier.
  const recoveryDetail = recovery?.[1] && turnFailureSentence(recovery[1]) === recovery[1] ? recovery[1] : null;
  const detailLine = errorDetail ?? recoveryDetail;
  const uncertain = reason === "delivery uncertain" || recovery !== null || feedback.some(note => note.status === "uncertain");
  if (uncertain) {
    return {
      line: `${capitalized(stuck ?? "the latest message")} may not have reached the task.`,
      body: [`${machine} lost contact while it was sent.`, ...(detailLine ? [detailLine] : [])],
      warn: MAY_RECEIVE_TWICE, retry: RESTART
    };
  }
  const reached = stuck ? `${capitalized(stuck)} did not reach it.` : null;
  const [, start, detail] = /^could not start \((\w+)\)(?:: (.*))?$/s.exec(reason) ?? [];
  if (start !== undefined) {
    const cure = detail === undefined ? null : startCure(start, detail);
    if (cure !== null) return { ...cure, body: [...cure.body, ...(reached ? [reached] : [])], warn: null, retry: RESTART };
    const why = start === "model_resolution_failed" ? `${machine} could not find the task’s model.` : `${machine} did not start the task.`;
    return { line: "This task couldn’t start.", body: [why, ...(reached ? [reached] : [])], warn: null, retry: RESTART };
  }
  const cutOff = /^the step was cut off (\d+) times in a row/.exec(reason)?.[1];
  const resumeDetail = /^the resume opener was refused \([^)]+\): (.*)$/s.exec(reason)?.[1] ?? null;
  const why = cutOff !== undefined ? `Its work was cut off ${cutOff} times in a row, so Regular Staff stopped trying.`
    : reason.startsWith("the resume opener was refused") ? "It was interrupted, and it could not pick up its work again."
    : turnFailureSentence(reason);
  const limit = usageLimit(reason);
  const next = limit === null ? null
    : limit.thisModelOnly
      ? `Choose another model in the conversation${limit.severalAccounts ? " or another account here" : ""}, or press Restart and retry after the limit resets.`
    : `Press Restart and retry after the limit resets${limit.severalAccounts ? ", or choose another account" : ""}. Another ${limit.tool} model does not help, but a backend that does not use this account can, in a new conversation.`;
  return { line: "This task is stuck.", body: [why, ...(next ? [next] : []), ...(resumeDetail ? [resumeDetail] : []), ...(reached ? [reached] : [])], warn: null, retry: RESTART };
}
