// @vitest-environment happy-dom
/** Risk: a kind of row in a chat stands open, has no way to close, or forgets that the person
 * opened it when it leaves the page. Gap: the other row tests draw on the server, where nothing
 * is pressed, and none of them holds every kind. A new kind of row must get its line here. */
import { createRawSnippet, mount, tick, unmount } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ToolRunSummary from "../src/components/conversation/ToolRunSummary.svelte";
import ProjectedMessage from "../src/components/conversation/view/ProjectedMessage.svelte";
import ProjectedRow from "../src/components/conversation/view/ProjectedRow.svelte";
import type { ToolRunSummary as ToolRunSummaryValue } from "../src/lib/conversation/toolCallPresentation";
import type { ConversationViewRow, ViewRowBody, ViewRowKind } from "../src/lib/conversation/view/contracts";
import type { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";

const content = [{ piece: "text" as const, text: "The sample report is ready." }];
const chief = { kind: "chief" as const, id: "chief" };
const step = { decisions: [], brief: "Draw the sample report.", brief_attachments: [] };
const decision = { decision: "send_back" as const, field_label: "Plan", decided_by: chief, decided_by_label: "Chief", note: "Add a total.", attachments: [], in_focus: true };
const sender = { sender: chief, sender_label: "Chief" };
const service = { service: "sample", service_name: "Sample Mail", account_id: "a1", account_name: "Work" };
const words = { title: "Send a mail", line: "To Ada", detail: "It sends one mail.", settled: null, about: null, recipients: null };

vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => ({ data: undefined, error: null }) }));

type Case = { body: unknown; says: string; card: string; link?: string; message?: true };
const message = (body: unknown): Case => ({ body, says: "", card: "", message: true });
const none = null; // The transcript draws no row for it, or it is part of a "Worked for" line.
const CASES: Record<ViewRowKind, Record<string, Case> | typeof none> = {
  prompt: {
    "from the owner": message({ kind: "prompt", content, sender: { kind: "owner", id: "owner" }, sender_label: "owner", mode: "queue", sent_at_unix_milliseconds: 1 }),
    "from an agent": { body: { kind: "prompt", content, ...sender, mode: "queue", sent_at_unix_milliseconds: 1 }, says: "Message received", card: content[0]!.text },
    "from Regular Staff": { body: { kind: "prompt", content, sender: null, sender_label: "Panels", mode: "queue", sent_at_unix_milliseconds: 1 }, says: "Regular Staff system", card: content[0]!.text },
    "with a decision": { body: { kind: "prompt", content, ...sender, mode: "queue", sent_at_unix_milliseconds: 1, worker_step: { ...step, brief: "", decisions: [decision] } }, says: "Sent back Plan", card: "Add a total." },
  },
  prompt_refused: {
    "from an agent": { body: { kind: "prompt_refused", content, ...sender, reason: "backend_rejected_prompt", refusal_detail: null }, says: "Not delivered", card: content[0]!.text },
    "that opens a step": { body: { kind: "prompt_refused", content, ...sender, reason: "backend_did_not_start", refusal_detail: "The sample agent did not start.", worker_step: { ...step, brief: "" } }, says: "Not delivered", card: "The sample agent did not start." },
  },
  prompt_uncertain: { "from an agent": { body: { kind: "prompt_uncertain", content, ...sender }, says: "Message", card: content[0]!.text } },
  prompt_discarded: { "from an agent": { body: { kind: "prompt_discarded", content, ...sender }, says: "Discarded", card: content[0]!.text } },
  agent_message: { "to the owner": message({ kind: "agent_message", content, to_owner: true }) },
  message_to_agent: {
    sent: { body: { kind: "message_to_agent", content, recipient: chief, delivery_failure: null }, says: "Message sent", card: content[0]!.text },
    failed: { body: { kind: "message_to_agent", content, recipient: chief, delivery_failure: "The sample machine is off." }, says: "Failed", card: "The sample machine is off." },
  },
  tool_call: {
    done: { body: { kind: "tool_call", tool_call_id: "t1", title: "npm test", tool_kind: "execute", detail: "12 passed", started_detail: null, capped_detail_sequence: null, status: "completed", launches_subagent: false }, says: "npm test", card: "12 passed" },
    failed: { body: { kind: "tool_call", tool_call_id: "t2", title: "npm test", tool_kind: "execute", detail: "1 of 12 did not pass", started_detail: null, capped_detail_sequence: null, status: "failed", launches_subagent: false }, says: "Failed", card: "1 of 12 did not pass" },
  },
  background_task_started: {
    task: { body: { kind: "background_task_started", task_id: "b1", task_description: "Watch the sample build", task_status: null, launches_subagent: false }, says: "Background task", card: "Watch the sample build" },
    subagent: { body: { kind: "background_task_started", task_id: "b2", task_description: "Read the sample files", task_status: "completed", launches_subagent: true }, says: "Read the sample files", card: "Read the sample files" },
    "failed subagent": { body: { kind: "background_task_started", task_id: "b3", task_description: "Read the sample files", task_status: "failed", launches_subagent: true }, says: "Failed", card: "Read the sample files" },
  },
  background_task_ended: {
    failed: { body: { kind: "background_task_ended", task_id: "b1", task_description: "Watch the sample build", task_status: "failed" }, says: "Failed", card: "Watch the sample build" },
    "timed out": { body: { kind: "background_task_ended", task_id: "b1", task_description: "Watch the sample build", task_status: "timed_out" }, says: "Timed out", card: "Watch the sample build" },
    stopped: { body: { kind: "background_task_ended", task_id: "b1", task_description: "Watch the sample build", task_status: "stopped" }, says: "Stopped", card: "Watch the sample build" },
  },
  permission_ask: {
    waiting: { body: { kind: "permission_ask", ask_id: "p1", title: "Run a command", detail: "npm publish", options: [], state: "live", dead_reason: null, answered_option_label: null }, says: "Run a command", card: "npm publish" },
    answered: { body: { kind: "permission_ask", ask_id: "p1", title: "Run a command", detail: "npm publish", options: [], state: "answered", dead_reason: null, answered_option_label: "Deny", answer_fate: "applied" }, says: "Permission denied", card: "npm publish" },
  },
  user_input: { waiting: { body: { kind: "user_input", request_id: "q1", questions: [{ question_id: "q", header: "Tone", question: "Which tone?", options: [], multi_select: false, allow_other: true }], state: "live", dead_reason: null, answers: null, failure_detail: null }, says: "Needs your answer", card: "Which tone?" } },
  credential_request: {
    waiting: { body: { kind: "credential_request", request_id: "k1", name: "SAMPLE_KEY", provider: "Sample", use: "Read the sample data.", auth_kind: "bearer", header_name: null, help: null, help_url: null, replacement: null, state: "pending", credential: null, delivery: null }, says: "Add a key from Sample", card: "Read the sample data." },
    declined: { body: { kind: "credential_request", request_id: "k1", name: "SAMPLE_KEY", provider: "Sample", use: "Read the sample data.", auth_kind: "bearer", header_name: null, help: null, help_url: null, replacement: null, state: "rejected", credential: null, delivery: { status: "refused", refusal_reason: null } }, says: "Not delivered", card: "Read the sample data." },
  },
  connection_card: {
    "sign-in": { body: { kind: "connection_card", card_id: "c1", state: "pending", delivery: null, words: { ...words, title: "Connect Sample", line:"To read the sample mail." }, card: { ...service, type: "sign_in", reason: "To read the sample mail." } }, says: "Connect Sample", card: "To read the sample mail." },
    action: { body: { kind: "connection_card", card_id: "c2", state: "pending", delivery: null, words, card: { ...service, type: "script", script_id: "s", script_name: "Sample", script_sha256: "0" } }, says: words.title, card: "Allow this script" },
    settled: { body: { kind: "connection_card", card_id: "c3", state: "declined", delivery: null, words: { ...words, settled: "Not allowed" }, card: { type: "command", approval_id: "a", runs: "command", name: "Checks", text: "npm run sample", secret_names: [], place: null, counts_later: false, accounts: [] } }, says: "Not allowed", card: "npm run sample" },
    "permission change": { body: { kind: "connection_card", card_id: "c4", state: "changed", delivery: null, words, card: { ...service, type: "permission_change", before:"changes", after:"custom", tools:[] } }, says: "Send a mail", card: "Undo" },
  },
  agent_turn_started: { started: { body: { kind: "agent_turn_started", reason: "A sample task ended." }, says: "Turn started", card: "A sample task ended." } },
  model_changed: { changed: { body: { kind: "model_changed", model: "sample-primary", reasoning_effort: null }, says: "Model changed", card: "Sample Primary" } },
  context_compacted: { compacted: { body: { kind: "context_compacted" }, says: "Context compacted", card: "summary" } },
  safety_check_refused: {
    refused: { body: { kind: "safety_check_refused", tool_call_id: "t", tool_name: "Bash", reason: "It deletes sample files." }, says: "Safety check blocked", card: "It deletes sample files." },
    "without a reason": { body: { kind: "safety_check_refused", tool_call_id: "t", tool_name: "Read", reason: null }, says: "Safety check blocked", card: "Read" },
  },
  command_reply: { reply: { body: { kind: "command_reply", reply_text: "Sample usage: 12%" }, says: "Command", card: "Sample usage: 12%" } },
  system_notice: { notice: { body: { kind: "system_notice", notice_text: "The sample model is busy." }, says: "Model", card: "The sample model is busy." } },
  ticket_created: { created: { body: { kind: "ticket_created", ticket_id: "t_1", title: "Draw the sample report" }, says: "Task created", link: "#/workspace/t_1", card: "Draw the sample report" } },
  manager_created: { created: { body: { kind: "manager_created", manager_id: "m_1", title: "Field notes" }, says: "Manager created", link: "#/workspace/manager/m_1", card: "Field notes" } },
  manager_setup: none, // Interactive setup cards have their own settled lines.
  package_drafted: { drafted: { body: { kind: "package_drafted", manager_id: "m_1", title: "Sample Manager" }, says: "Copy for others", card: "Sample Manager" } },
  proposal_filed: { filed: { body: { kind: "proposal_filed", ticket_id: "t_1", ticket_title: "Draw the sample report", field_label: "Plan" }, says: "Proposed Plan", link: "#/workspace/t_1", card: "Draw the sample report" } },
  proposal_decided: { approved: { body: { kind: "proposal_decided", ticket_id: "t_1", ticket_title: "Draw the sample report", field_label: "Plan", decision: "approve" }, says: "Approved Plan", link: "#/workspace/t_1", card: "Draw the sample report" } },
  turn_ended: {
    failed: { body: { kind: "turn_ended", ending: "failed", error_summary: "rate limit reached for sample-primary (resets in 41m)", automatic_compaction_result: null }, says: "This turn failed", card: "Choose another model" },
    interrupted: { body: { kind: "turn_ended", ending: "interrupted", error_summary: null, automatic_compaction_result: null }, says: "Stopped before it finished", card: "Stopped before it finished" },
    "not compacted": { body: { kind: "turn_ended", ending: "completed", error_summary: null, automatic_compaction_result: "not_compacted" }, says: "Context was not compacted", card: "Context was not compacted" },
  },
  turn_stopped: { stopped: { body: { kind: "turn_stopped" }, says: "Stopped before it finished", card: "Stopped before it finished" } },
  token_usage: none,
};

const MESSAGE_KINDS = new Set<ViewRowKind>(["prompt", "prompt_refused", "prompt_uncertain", "prompt_discarded"]);
let shown: ReturnType<typeof mount> | null = null;
const lines = () => [...document.querySelectorAll<HTMLButtonElement>("button.cv-item-row")].filter(line => !line.closest("[inert]"));

async function clear() {
  const old = shown;
  shown = null;
  if (old) await unmount(old);
}

async function draw(lens: ConversationViewReader["lens"], key: string, body: ViewRowBody, row_kind: ViewRowKind, latest = "") {
  await clear();
  document.body.replaceChildren();
  const item = { kind: "row", key, row_kind, turn_key: "turn", work_group_key: null, source_sequence: 1, created_at: 1,
    order: { sequence: 1, slot: 0 }, body: { kind: "inline", value: body } } as unknown as ConversationViewRow;
  const reader = { id: `chat-${lens}`, lens, restorationAnchor: null, restorationAttempt: 0, status: null, textBodyReady: () => {}, failTextRestoration: () => {},
    pages: [{ items: [{ kind: "turn", key: "turn", settled: true, latest_message_key: latest }] }] } as unknown as ConversationViewReader;
  shown = MESSAGE_KINDS.has(row_kind)
    ? mount(ProjectedMessage, { target: document.body, props: { item, local: null, reader, ownSenderLabel: "owner" } })
    : mount(ProjectedRow, { target: document.body, props: { item, reader, models: [], ownSenderLabel: "owner", openRows, wholeDetails: new SvelteMap(), onEmptyEnding: () => {} } });
  await tick();
}
let openRows = new SvelteSet<string>();

beforeEach(() => {
  openRows = new SvelteSet();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(clear);

const FAILURE = /failed|not delivered|timed out/i;
async function opensAndCloses(redraw: () => Promise<void>, { says, card }: Pick<Case, "says" | "card">) {
  await redraw();
  expect(lines()).toHaveLength(1);
  const line = lines()[0]!;
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(line.textContent).toContain(says);
  expect(line.parentElement!.classList.contains("is-failed")).toBe(FAILURE.test(says));
  // The line is everything that shows.
  const visible = document.body.cloneNode(true) as HTMLElement;
  visible.querySelectorAll("[inert], button.cv-item-row, .cv-item-copy").forEach(node => node.remove());
  expect(visible.textContent!.trim()).toBe("");

  line.click();
  await tick();
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".cv-item-details")!.textContent).toContain(card);
  await redraw();
  expect(lines()[0]!.getAttribute("aria-expanded")).toBe("true");
  lines()[0]!.click();
  await tick();
  expect(lines()[0]!.getAttribute("aria-expanded")).toBe("false");
}

it("draws each kind that is not a message as one closed line that opens its card or follows its link, in each view", { timeout: 30_000 }, async () => {
  for (const lens of ["focus", "team", "full"] as const)
    for (const [kind, cases] of Object.entries(CASES) as [ViewRowKind, Record<string, Case> | null][])
      for (const [name, each] of Object.entries(cases ?? {})) {
        const redraw = () => draw(lens, `${kind}:${name}`, each.body as ViewRowBody, kind);
        try {
          if (["permission_ask","credential_request","connection_card"].includes(kind)) {
            await redraw();
            const card = document.querySelector(".permission-card")!;
            expect(card.textContent).toContain(each.says);
            const toggle = card.querySelector<HTMLButtonElement>("button[aria-expanded]");
            if (toggle) {
              const open = !["answered","settled"].includes(name);
              expect(toggle.getAttribute("aria-expanded")).toBe(String(open));
              toggle.click();
              await tick();
              expect(toggle.getAttribute("aria-expanded")).toBe(String(!open));
            }
            expect(card.textContent).toContain(each.card);
            continue;
          }
          if (each.link) {
            await redraw();
            const link = document.querySelector("a.cv-item-row");
            expect(link?.getAttribute("href")).toBe(each.link);
            expect(link?.textContent).toContain(each.says);
            expect(link?.textContent).toContain(each.card);
            expect(lines()).toEqual([]);
            continue;
          }
          if (!each.message) { await opensAndCloses(redraw, each); continue; }
          await redraw();
          expect(lines()).toEqual([]);
          expect(document.body.textContent).toContain(content[0]!.text);
        } catch (problem) { throw new Error(`${lens}, ${kind}, ${name}`, { cause: problem }); }
      }
  await clear();
  const summary = { sentence: "Ran 3 commands", failedCount: 1, running: null, iconPaths: [], glyphKind: "execute" } satisfies ToolRunSummaryValue;
  shown = mount(ToolRunSummary, { target: document.body, props: { summary, onToggle: () => {}, steps: createRawSnippet(() => ({ render: () => "<p></p>" })) } });
  expect(document.querySelector(".cv-item.is-failed")!.textContent).toContain("1 failed");
});

it("folds what an agent wrote during its work, and never its reply", async () => {
  const body = { kind: "agent_message", content, to_owner: false } as ViewRowBody;
  await opensAndCloses(() => draw("full", "note", body, "agent_message"), { says: "Working note", card: content[0]!.text });
  await draw("full", "reply", body, "agent_message", "reply");
  expect(lines()).toEqual([]);
});

it("a request that waits starts open, and closes itself when it is answered", async () => {
  const requests: [ViewRowKind, string, object][] = [
    ["credential_request", "waiting", { state: "rejected" }],
    ["connection_card", "sign-in", { state: "declined", words: { ...words, settled: "Not connected" } }],
    ["connection_card", "action", { state: "declined", words: { ...words, settled: "Not allowed" } }],
    ["permission_ask", "waiting", { state: "answered", answered_option_label: "Deny" }],
  ];
  for (const [kind, name, answer] of requests) {
    const body = CASES[kind]![name]!.body as ViewRowBody;
    const key = `answer:${kind}:${name}`;
    await draw("team", key, body, kind);
    expect(document.querySelector(".permission-card .done")).toBeNull();
    expect(document.querySelector(".permission-card [aria-expanded=false]")).toBeNull();
    await draw("team", key, { ...body, ...answer } as ViewRowBody, kind);
    expect(document.querySelector(".permission-card .done")).not.toBeNull();
    expect(document.querySelector(".permission-card [aria-expanded=true]")).toBeNull();
  }
});
