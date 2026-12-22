import { readableConversationDetail } from "../conversationDetail";
import type { ToolCallRow } from "../transcript";
import {
  callArguments,
  commandWithoutShellInvocation,
  countToolRun,
  namedTool,
  searchFoundNothing,
  toolGlyphKind,
  type ToolGlyphKind,
  type ToolRunCounts
} from "../toolRunKind";

export type ToolCallOutcome = "running" | "completed" | "failed" | "no_matches";

export type ToolCallPresentation = {
  iconPaths: readonly string[];
  glyphKind: ToolGlyphKind;
  title: string;
  summary: string | null;
  summaryInFull: string | null;
  summaryIsLiteral: boolean;
  sentence: string;
  detail: string | null;
  canExpand: boolean;
  outcome: ToolCallOutcome;
  ended: string | null;
  subagent: boolean;
};

type ToolCallLine = {
  title: string;
  summary: string | null;
  summaryInFull?: string | null;
  literal?: boolean;
  detail?: string | null;
};

const STEP_ICON_PATHS: Record<ToolGlyphKind, readonly string[]> = {
  read: [
    "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z",
    "M14 3v5h5"
  ],
  edit: ["M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"],
  delete: [
    "M4 7h16",
    "M9 7V4h6v3",
    "M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13",
    "M10 11v6",
    "M14 11v6"
  ],
  move: ["M5 12h14", "m13 6 6 6-6 6"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14", "m21 21-4.3-4.3"],
  execute: ["m5 7 5 5-5 5", "M13 17h6"],
  think: [
    "M12 3a5 5 0 0 0-3 9c.6.5 1 1.2 1 2v1h4v-1c0-.8.4-1.5 1-2a5 5 0 0 0-3-9z",
    "M10 20h4"
  ],
  todo: ["m4 6.5 1.5 1.5L8.5 5", "M12 6.5h8", "m4 13.5 1.5 1.5 3-3", "M12 13.5h8", "M5 20h.01", "M12 20h8"],
  fetch: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18", "M3 12h18", "M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"],
  switch_mode: ["M4 9h13", "m14 6 3 3-3 3", "M20 15H7", "m10 12-3 3 3 3"],
  other: ["M6 12h.01", "M12 12h.01", "M18 12h.01"]
};

const TOOL_CALL_PHRASES: Partial<Record<ToolGlyphKind, string>> = {
  read: "Read",
  edit: "Edited",
  delete: "Deleted",
  move: "Moved",
  search: "Searched for",
  execute: "Ran",
  fetch: "Fetched",
  switch_mode: "Switched mode"
};

/**
 * Only these named argument fields may be the call's subject, because an arbitrary value could
 * put a payload or secret on the line.
 */
const CALL_SUBJECT_ARGUMENT_NAMES: readonly string[] = [
  "command",
  "file_path",
  "notebook_path",
  "pattern",
  "url",
  "query",
  "subject",
  "description"
];

const TOOL_KIND_WORDS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "delete",
  "move",
  "search",
  "grep",
  "glob",
  "execute",
  "terminal",
  "command",
  "shell",
  "bash",
  "fetch"
]);

const TOOL_CALL_SUMMARY_MAXIMUM_CHARACTERS = 80;

function identifyingFact(
  startedDetail: string | null,
  detail: string | null
): string | null {
  // Read the start before the finish so output never replaces identity.
  for (const written of [startedDetail, detail]) {
    if (written === null) continue;
    const trimmed = written.trim();
    if (trimmed === "") continue;
    const given = callArguments(trimmed);
    if (given === null) continue;
    const subject = subjectOf(given);
    if (subject !== null) return subject;
  }
  return null;
}

function spokenDetail(
  startedDetail: string | null,
  detail: string | null
): string | null {
  for (const written of [startedDetail, detail]) {
    if (written === null) continue;
    const trimmed = written.trim();
    if (trimmed === "" || trimmed.includes("\n") || callArguments(trimmed) !== null) {
      continue;
    }
    return trimmed;
  }
  return null;
}

function withoutTheKindItStated(text: string, toolKind: string): string {
  const stated = /^([\p{L}_]+)\s*:\s*(\S[\s\S]*)$/u.exec(text);
  if (!stated) return text;
  const front = stated[1].toLowerCase();
  const kindsItCouldBe = new Set<string>([
    toolKind.trim().toLowerCase(),
    toolGlyphKind(toolKind)
  ]);
  return kindsItCouldBe.has(front) || TOOL_KIND_WORDS.has(front)
    ? stated[2].trim()
    : text;
}

function subjectOf(given: Record<string, unknown>): string | null {
  for (const name of CALL_SUBJECT_ARGUMENT_NAMES) {
    const value = given[name];
    if (typeof value !== "string") continue;
    const said = firstLine(value);
    if (said !== "") return said;
  }
  return null;
}

function firstLine(text: string): string {
  const at = text.indexOf("\n");
  return (at === -1 ? text : text.slice(0, at)).trim();
}

function shortened(text: string): string {
  return text.length <= TOOL_CALL_SUMMARY_MAXIMUM_CHARACTERS
    ? text
    : `${text.slice(0, TOOL_CALL_SUMMARY_MAXIMUM_CHARACTERS - 1).trimEnd()}…`;
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function addsNothingTo(said: string, within: string): boolean {
  const sought = words(said);
  const already = words(within);
  if (sought.length === 0) return true;
  if (sought.length > already.length) return false;
  for (let from = 0; from <= already.length - sought.length; from += 1) {
    if (sought.every((word, at) => already[from + at] === word)) return true;
  }
  return false;
}

function toolCallLine(row: ToolCallRow): ToolCallLine {
  // A capped output fragment can lose the shape the rules read, so a capped row's line is drawn
  // only from what is whole.
  const wholeDetail = typeof row.cappedDetailSequence === "number" ? null : row.detail;
  const known = knownToolLine(row, wholeDetail);
  if (known !== null) return known;
  const tool = namedTool(row);
  const written = withoutTheKindItStated(
    commandWithoutShellInvocation(row.title.trim()),
    tool
  );
  const titleNamesTheTool = row.title.trim().toLowerCase() === tool.trim().toLowerCase();
  const kind = toolGlyphKind(tool);
  const phrase = TOOL_CALL_PHRASES[kind];
  const spoken =
    identifyingFact(row.startedDetail, wholeDetail) ??
    (titleNamesTheTool ? spokenDetail(row.startedDetail, wholeDetail) : written);
  const subject = spoken === null ? null : commandWithoutShellInvocation(spoken);
  const title = phrase !== undefined && subject !== null ? phrase : written;
  if (subject === null || addsNothingTo(subject, title)) return { title, summary: null };
  return subjectLine(title, subject, kind);
}

const LITERAL_SUBJECT_KINDS: ReadonlySet<ToolGlyphKind> = new Set(["read", "edit", "delete", "move", "search", "execute", "fetch"]);

function subjectLine(title: string, subject: string, kind: ToolGlyphKind, literal = LITERAL_SUBJECT_KINDS.has(kind)): ToolCallLine {
  const whole = subject.trim();
  let compact = whole;
  if (kind === "read" || kind === "edit" || kind === "delete" || kind === "move") {
    compact = pathTail(whole);
  } else if (kind === "fetch") {
    compact = whole.replace(/^https?:\/\/(?:www\.)?/i, "");
  }
  const summary = shortened(compact);
  return { title, summary, summaryInFull: summary === whole ? null : whole, literal };
}

const PATH_SEGMENTS_KEPT = 2;

function pathTail(path: string): string {
  if (/\s/.test(path) || !/^(?:\/|~\/|[A-Za-z]:[\\/])/.test(path)) return path;
  const segments = path.split(/[\\/]/).filter((segment) => segment !== "");
  if (segments.length <= PATH_SEGMENTS_KEPT + 1) return path;
  return `…/${segments.slice(-PATH_SEGMENTS_KEPT).join("/")}`;
}

type TodoEntry = { content: string; status: string; activeForm?: string };

const TODO_MARKS: Record<string, string> = {
  completed: "✓",
  in_progress: "→",
  pending: "○"
};

function todoEntries(started: string | null): TodoEntry[] | null {
  const given = started === null ? null : callArguments(started.trim());
  const todos = given?.todos;
  if (!Array.isArray(todos)) return null;
  return todos.flatMap((todo): TodoEntry[] => {
    if (todo === null || typeof todo !== "object") return [];
    const { content, status, activeForm } = todo as Record<string, unknown>;
    if (typeof content !== "string") return [];
    return [{
      content,
      status: typeof status === "string" ? status : "pending",
      activeForm: typeof activeForm === "string" ? activeForm : undefined
    }];
  });
}

function todoLine(started: string | null): ToolCallLine {
  const entries = todoEntries(started);
  if (entries === null || entries.length === 0) {
    return { title: "Updated to-dos", summary: null, detail: null };
  }
  const done = entries.filter((entry) => entry.status === "completed").length;
  const current = entries.find((entry) => entry.status === "in_progress");
  const counted = `${done} of ${entries.length} done`;
  return {
    title: "Updated to-dos",
    summary: shortened(current ? `${counted} · ${current.activeForm ?? current.content}` : counted),
    detail: entries
      .map((entry) => `${TODO_MARKS[entry.status] ?? TODO_MARKS.pending} ${entry.content}`)
      .join("\n")
  };
}

const FILE_CHANGE_TITLE = /^Change (.+)$/;

function fileChangeLine(row: ToolCallRow, named: string): ToolCallLine {
  const changes = (row.startedDetail ?? row.detail ?? "")
    .split("\n")
    .map((line) => /^(add|update|delete|move)\s+(.+)$/.exec(line.trim()))
    .flatMap((match) => (match ? [{ kind: match[1], path: match[2] }] : []));
  const kinds = new Set(changes.map((change) => change.kind));
  const verb =
    kinds.size === 1 && kinds.has("add") ? "Created"
    : kinds.size === 1 && kinds.has("delete") ? "Deleted"
    : "Edited";
  const count = /^(\d+) files$/.exec(named);
  if (count === null) return subjectLine(verb, named, "edit");
  const names = changes.map((change) => change.path.split(/[\\/]/).at(-1) ?? change.path);
  return {
    title: `${verb} ${count[1]} files`,
    summary: names.length === 0 ? null : shortened(names.join(", ")),
    summaryInFull: names.length === 0 ? null : changes.map((change) => change.path).join(", "),
    literal: true
  };
}

function knownToolLine(row: ToolCallRow, wholeDetail: string | null): ToolCallLine | null {
  const title = row.title.trim();
  const change = FILE_CHANGE_TITLE.exec(title);
  if (change && toolGlyphKind(row.toolKind) === "edit" && callArguments(row.startedDetail ?? "") === null) {
    return fileChangeLine(row, change[1]);
  }
  const tool = namedTool(row);
  const name = tool.trim().toLowerCase();
  const given = callArguments(row.startedDetail?.trim() ?? "");
  const named = (key: string): string | null => {
    const value = given?.[key];
    return typeof value === "string" && value.trim() !== "" ? firstLine(value) : null;
  };
  switch (name) {
    case "todowrite":
      return todoLine(row.startedDetail);
    case "write": {
      const path = named("file_path");
      if (path === null) return null;
      const created = /^File created successfully/i.test(wholeDetail?.trim() ?? "");
      return subjectLine(created ? "Created" : "Wrote", path, "edit");
    }
    case "glob":
    case "ls": {
      const pattern = named("pattern") ?? named("path");
      return pattern === null ? null : subjectLine("Listed files", pattern, "search");
    }
    case "websearch": {
      const query = named("query");
      return query === null ? null : subjectLine("Searched the web for", query, "search", false);
    }
    case "task":
    case "agent": {
      const description = named("description");
      return { title: SUBAGENT_LABEL, summary: description === null ? null : shortened(description) };
    }
    case "exitplanmode":
      return { title: "Presented a plan", summary: null };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(title);
  if (mcp) return { title: "Used", summary: shortened(`${mcp[1]} · ${mcp[2]}`), literal: true };
  return null;
}

function lineShowsWholeDetail(line: ToolCallLine, detail: string): boolean {
  return addsNothingTo(detail, `${line.title} ${line.summaryInFull ?? line.summary ?? ""}`);
}

const RUNNING_VERBS: Readonly<Record<string, string>> = {
  Ran: "Running",
  Read: "Reading",
  Edited: "Editing",
  Created: "Creating",
  Wrote: "Writing",
  Deleted: "Deleting",
  Moved: "Moving",
  Searched: "Searching",
  Listed: "Listing",
  Fetched: "Fetching",
  Switched: "Switching",
  Updated: "Updating",
  Presented: "Presenting",
  Used: "Using"
};

export function presentTense(sentence: string): string {
  const match = /^(\S+)(.*)$/s.exec(sentence);
  if (match === null) return sentence;
  const running = RUNNING_VERBS[match[1]!];
  return running === undefined ? sentence : `${running}${match[2]}`;
}

export const SUBAGENT_LABEL = "Subagent";

function searchCount(line: ToolCallLine, row: ToolCallRow, detail: string | null): string | null {
  if (!line.title.startsWith(TOOL_CALL_PHRASES.search!) || row.status !== "completed" || row.cappedDetailSequence !== null) return null;
  const lines = (detail ?? "").split("\n").map(each => each.trim()).filter(each => each !== "" && each !== "--");
  if (lines.length === 0) return null;
  const found = /^Found (\d+) (\w+)/.exec(lines[0]!);
  if (found !== null) return `${found[1]} ${found[2]}`;
  return `${lines.length} ${lines.length === 1 ? "match" : "matches"}`;
}

export function presentToolCall(row: ToolCallRow): ToolCallPresentation {
  const line = toolCallLine(row);
  const noMatches = searchFoundNothing(row);
  const detail = line.detail !== undefined
    ? line.detail
    : noMatches ? null : readableConversationDetail(row.progress ?? row.detail);
  // A capped row must open whatever its start looks like, or a first line repeating the title
  // could hide the rest of the output.
  const capped = row.progress === null && typeof row.cappedDetailSequence === "number";
  const subagent = row.launchesSubagent === true || line.title === SUBAGENT_LABEL;
  const title = subagent ? SUBAGENT_LABEL : row.status === "running" ? presentTense(line.title) : line.title;
  const outcome: ToolCallOutcome = noMatches ? "no_matches" : row.status;
  return {
    iconPaths: STEP_ICON_PATHS[toolGlyphKind(namedTool(row))],
    glyphKind: toolGlyphKind(namedTool(row)),
    title,
    summary: line.summary,
    summaryInFull: line.summaryInFull ?? null,
    summaryIsLiteral: line.summary !== null && line.literal === true,
    sentence: line.summary === null ? title : `${title} ${line.summary}`,
    detail,
    canExpand: (capped && line.detail === undefined)
      || (detail !== null && !lineShowsWholeDetail(line, detail)),
    outcome,
    ended: outcome === "failed" ? "Failed" : outcome === "no_matches" ? "No matches" : searchCount(line, row, detail),
    subagent
  };
}

export type ToolRunSummary = {
  sentence: string;
  failedCount: number;
  running: ToolCallPresentation | null;
  iconPaths: readonly string[];
  glyphKind: ToolGlyphKind;
};

const RUN_PHRASES: Partial<Record<ToolGlyphKind, (count: number) => string>> = {
  execute: (n) => `ran ${n} ${n === 1 ? "command" : "commands"}`,
  read: (n) => `read ${n} ${n === 1 ? "file" : "files"}`,
  edit: (n) => `edited ${n} ${n === 1 ? "file" : "files"}`,
  delete: (n) => `deleted ${n} ${n === 1 ? "file" : "files"}`,
  move: (n) => `moved ${n} ${n === 1 ? "file" : "files"}`,
  search: (n) => `searched ${n} ${n === 1 ? "time" : "times"}`,
  fetch: (n) => `fetched ${n} ${n === 1 ? "page" : "pages"}`,
  todo: () => "updated to-dos"
};
const RUN_PHRASES_SHOWN = 3;

function otherSteps(n: number): string {
  return `${n} other ${n === 1 ? "step" : "steps"}`;
}

export function summarizeToolRun(rows: readonly ToolCallRow[], total = rows.length, counted: ToolRunCounts | null = null): ToolRunSummary {
  let running: ToolCallRow | null = null;
  for (const row of rows) if (row.status === "running") running = row;
  const runningPresentation = running === null ? null : presentToolCall(running);
  const callCount = Math.max(total, rows.length);
  const atHand = countToolRun(rows);
  const whole = rows.length > 0 && rows.length >= callCount ? atHand
    : counted !== null && counted.kinds.reduce((sum, { count }) => sum + count, 0) === callCount ? counted
    : null;
  const { kinds, failedCount } = whole ?? atHand;
  const busiest = [...kinds].sort((a, b) => b.count - a.count)[0]?.kind ?? "other";
  const iconPaths = runningPresentation?.iconPaths ?? STEP_ICON_PATHS[busiest];
  const glyphKind = runningPresentation?.glyphKind ?? busiest;
  if (whole === null) {
    return { sentence: `${callCount} tool ${callCount === 1 ? "call" : "calls"}`, failedCount, running: runningPresentation, iconPaths, glyphKind };
  }
  const phrases: string[] = [];
  let unnamed = 0;
  for (const { kind, count } of kinds) {
    const phrase = RUN_PHRASES[kind];
    if (phrase === undefined || phrases.length >= RUN_PHRASES_SHOWN) unnamed += count;
    else phrases.push(phrase(count));
  }
  if (unnamed > 0) phrases.push(phrases.length === 0 ? `used ${unnamed} ${unnamed === 1 ? "tool" : "tools"}` : otherSteps(unnamed));
  const joined = phrases.join(", ");
  return { sentence: joined.charAt(0).toUpperCase() + joined.slice(1), failedCount, running: runningPresentation, iconPaths, glyphKind };
}
