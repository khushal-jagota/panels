import { render } from "svelte/server";
import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
import { describe, expect, it } from "vitest";
import { tabStorage } from "./support/tabStorage";
import PermissionAskCard from "../src/components/conversation/PermissionAskCard.svelte";
import UserInputQuestionPanel from "../src/components/conversation/UserInputQuestionPanel.svelte";
import KeyRequestCard from "../src/components/connections/KeyRequestCard.svelte";
import ConnectionCard from "../src/components/connections/ConnectionCard.svelte";
import AskItem from "../src/components/conversation/items/AskItem.svelte";
import { userInputOptionForKey } from "../src/lib/conversation/userInput";
import { requestLines } from "../src/lib/conversation/connectionCard";
import { pastedKeyNote } from "../src/lib/conversation/credentialRequest.svelte";
import type { CredentialRequestRowBody } from "../src/lib/conversation/view/contracts";

const command = "xcrun altool --upload-app -f build/Wren-41.ipa -t ios --apiKey $ASC_KEY_ID";
const ask = {
  askId: "ask-1",
  title: "Upload Wren build 41 to TestFlight",
  detail: command,
  options: [
    { option_id: "deny", label: "Deny", option_kind: "reject_once" },
    { option_id: "always", label: "Always allow uploads", option_kind: "allow_always" },
    { option_id: "allow", label: "Allow once", option_kind: "allow_once" }
  ]
};

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const withQueries = ((renderer: never, props: never) => {
  setQueryClientContext(new QueryClient());
  return ConnectionCard(renderer, props);
}) as unknown as typeof ConnectionCard;
describe("the question for a command", () => {
  const card = {
    kind: "connection_card", card_id: "card-1", state: "pending", delivery: null,
    card: { type: "command", approval_id: "a", runs: "command", name: "Checks", text: "npm test\u202e && ls", secret_names: [], place: null, counts_later: false, accounts: [] },
    words: { title: "Let Regular Staff run the command “Checks”", line: "If the command changes, it asks again.", detail: "It runs with full access.", settled: null, about: null, recipients: null }
  } as const;
  it("shows the whole text with its hidden characters, and two answers", () => {
    const { body } = render(withQueries, { props: { onPage: true, card: { ...card, card: { ...card.card, secret_names: [] } } } });
    const order = [card.words.title, card.words.line, "npm test[U+202E] &amp;&amp; ls", card.words.detail, "Allow this command", ">No<"].map(text => body.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(count(body, "data-connection-answer=")).toBe(2);
  });
});

describe("the permission ask", () => {
  it("says who gave an answer that no person gave", () => {
    const row = { key: "1", kind: "permission_ask", askId: "a", title: "Run a command", detail: null, options: ask.options, state: "answered", deadReason: null, answeredOptionLabel: "Allow once" } as const;
    const label = (answeredBy: "time_limit" | "dangerous_mode" | null) => render(AskItem, { props: { row: { ...row, answeredBy }, conversationId: "c" } }).body;
    expect(label(null)).not.toContain("allowed once by");
    expect(label("dangerous_mode")).toContain("Permission allowed once by Dangerous mode");
    expect(label("time_limit")).toContain("Permission denied, no answer in one minute");
  });

  it("says what a preview can do, before the command and apart from the agent's reason", () => {
    const reason = "I show the page. ".repeat(200).trim();
    const { body } = render(PermissionAskCard, { props: { ask: { ...ask, title: "Run a command", detail: "panels preview register --port 4000", reason }, onAnswer: () => {} } });
    const order = ["Run a command", "<strong>Regular Staff:</strong> If you allow this, the preview opens with your login and can act as you.", "data-conversation-ask-detail", reason].map(text => body.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(render(PermissionAskCard, { props: { ask, onAnswer: () => {} } }).body).not.toContain("Regular Staff:");
  });

  it("omits the session-wide allow option when Claude suppresses it", () => {
    const restricted = { ...ask, title: "Read [the plan](/files/plan.md)?", options: ask.options.filter(option => option.option_id !== "always") };
    const { body } = render(PermissionAskCard, { props: { ask: restricted, onAnswer: () => {} } });
    expect(body).toContain('href="/files/plan.md"');
    expect(body).not.toContain('data-conversation-ask-action="always"');
  });

  it("answers with one list of numbered tiles, allow once first, none pre-chosen; Deny is option row 3, docked too", () => {
    const { body } = render(PermissionAskCard, { props: { ask, onAnswer: () => {}, docked: true } });
    const order = [...body.matchAll(/data-conversation-ask-action="([^"]+)"/g)].map((match) => match[1]);
    expect(order).toEqual(["allow", "always", "deny"]);
    expect(body).toMatch(/data-conversation-ask-action="deny"[^>]*aria-keyshortcuts="3"/);
    const alone = render(PermissionAskCard, { props: { ask, onAnswer: () => {} } }).body;
    expect([...alone.matchAll(/data-conversation-ask-action="([^"]+)"/g)].map((match) => match[1])).toEqual(["allow", "always", "deny"]);
    expect(alone).toMatch(/data-conversation-ask-action="deny"[^>]*aria-keyshortcuts="3"/);
    expect(body).not.toContain("cv-button--primary");
    expect(body).not.toContain("cv-button--outline");
    expect(count(body, "is-selected")).toBe(0);
    expect(body).not.toContain("aria-pressed");
    expect(count(body, "is-quiet")).toBe(0);
    expect(body).toMatch(/data-conversation-ask-action="allow"[^>]*aria-keyshortcuts="1"/);
    expect(body.indexOf("xcrun altool")).toBeLessThan(body.indexOf('data-conversation-ask-action="allow"'));
  });

  it("offers Stop turn as a small button (stop square + label) in its header when the waiting turn can be stopped", () => {
    const { body } = render(PermissionAskCard, { props: { ask, onAnswer: () => {}, onStop: () => {} } });
    expect(count(body, "data-conversation-stop")).toBe(1);
    expect(body).toMatch(/<button type="button" class="cv-ask-stop[^"]*"[^>]*data-conversation-stop[^>]*><svg class="cv-ask-stop-mark[^"]*" viewBox="0 0 16 16"[^>]*><rect[^>]*><\/rect><\/svg>Stop turn<\/button>/);
    expect(body.indexOf("data-conversation-ask-stop")).toBeLessThan(body.indexOf(ask.title));
    expect(body.indexOf("data-conversation-ask-stop")).toBeLessThan(body.indexOf('data-conversation-ask-action="allow"'));
  });

  it("never substitutes a broader grant or invents an answer when one-time approval is absent", () => {
    // Risk: a character that no screen shows makes one address read as another, and the person allows it.
    const [to, text] = requestLines(JSON.stringify({ to: "ada@\u202Egro.live\u200B", body: "Hi\r\n\t\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F" }));
    expect(to!.value).toBe("ada@[U+202E]gro.live[U+200B]");
    expect(text!.value).toBe("Hi\r\n\t\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F");
    expect(requestLines(JSON.stringify({ "send\u202ETo": "x" }))[0]!.name).toBe("Send[U+202E]To");
    expect(requestLines("a\uFE0Fb\u200Dc")[0]!.value).toBe("a[U+FE0F]b[U+200D]c");

    const options = [
      { option_id: "plan_bypass", option_kind: "allow_plan_bypass", label: "Bypass plan once" },
      ...ask.options.slice(0, 2)
    ];
    const { body } = render(PermissionAskCard, { props: { ask: { ...ask, options }, onAnswer: () => {} } });
    expect([...body.matchAll(/data-conversation-ask-action="([^"]+)"/g)].map(match => match[1]))
      .toEqual(["plan_bypass", "always", "deny"]);
    expect(body).not.toContain('aria-keyshortcuts="1"');
    expect(body).not.toContain('data-conversation-ask-emphasis="primary"');
  });
});

// Risk: A denial, or a grant for the session, read as allowed once would misstate what the agent
// may now do.
describe("the permission ask in the thread", () => {
  const permissionRow = {
    key: "p1", kind: "permission_ask" as const, sequence: 1, createdAt: 1, askId: ask.askId, title: ask.title,
    detail: command, options: ask.options, state: "answered" as const, deadReason: null, answeredOptionLabel: "Deny"
  };

  it("waits as one closed accent line, then records what the chosen option granted, by its kind", () => {
    const said = (answeredOptionLabel: string, options: typeof ask.options = ask.options) =>
      render(AskItem, { props: { conversationId: "c", row: { ...permissionRow, options, answeredOptionLabel } } }).body;
    expect(said("Allow once")).toContain(">Permission allowed once<");
    expect(said("Always allow uploads")).toContain(">Permission always allowed<");
    expect(said("Deny")).toContain(">Permission denied<");
    expect(said("Bypass plan once", [{ option_id: "b", label: "Bypass plan once", option_kind: "allow_plan_bypass" }]))
      .toContain(">Permission: Bypass plan once<");
    const live = render(AskItem, { props: { conversationId: "c", row: { ...permissionRow, state: "live" as const, answeredOptionLabel: null } } }).body;
    expect(live).toMatch(/data-conversation-row="permission_ask"[^>]*data-conversation-ask-state="live"/);
    expect(live).toContain("is-waiting");
    expect(live).toContain(">Needs your permission<");
    expect(live).toContain('aria-expanded="false"');
    expect(live).not.toContain(command);
    const answered = render(AskItem, { props: { conversationId: "c", row: { ...permissionRow, answerFate: "saved" } } }).body;
    expect(answered).toContain(">Not delivered yet<");
    expect(answered).not.toContain("Answer saved at home");
    expect(answered).toMatch(/data-conversation-ask-state="answered"/);
    expect(answered).toContain(`>${ask.title}<`);
    expect(answered).toMatch(/<button type="button" class="cv-item-row[^"]*" aria-expanded="false"/);
  });
});

describe("the question panel", () => {
  it("says where it is in the questions, with no confirm pill and no pre-highlighted row", () => {
    const { body } = render(UserInputQuestionPanel, {
      props: { messageKey: "question-conversation", uploadDestination: { kind: "conversation", id: "question-conversation", expected_conversation_id: "question-conversation" },
        request: {
          requestId: "q-1",
          questions: [
            {
              question_id: "style",
              header: "Style",
              question: "Which illustration direction?",
              multi_select: false,
              allow_other: true,
              options: [{ label: "Soft shapes", description: "Rounded forms." }]
            },
            {
              question_id: "tone",
              header: "Tone",
              question: "Which tone?",
              multi_select: true,
              allow_other: false,
              options: [{ label: "Warm", description: "" }]
            }
          ]
        }
      }
    });
    expect(body).toContain("1 of 2");
    expect(body).not.toContain(">Style<");
    expect(body).not.toContain('class="topic');
    expect(body).toContain("Needs your answer");
    expect(body).toContain("Which illustration direction?");
    expect(body).not.toContain("data-user-input-continue");
    expect(body).not.toContain("cv-button--primary");
    expect(body).toMatch(/data-user-input-back[^>]*disabled/);
    expect(body).not.toMatch(/data-user-input-forward[^>]*disabled/);
    expect(body).not.toContain("is-focused");
    expect(body).not.toContain("is-selected");
    expect(body).toMatch(/class="cv-ask-row[^"]*"[^>]*data-user-input-option="Soft shapes"/);
    expect(body).toMatch(/aria-keyshortcuts="1"/);
    expect(body).toContain("Something else…");
  });

  it("draws no pill for a several-answer question: rows toggle and the composer sends", () => {
    const { body } = render(UserInputQuestionPanel, {
      props: { messageKey: "question-conversation", uploadDestination: { kind: "conversation", id: "question-conversation", expected_conversation_id: "question-conversation" },
        onStop: () => {},
        request: {
          requestId: "q-multi",
          questions: [{ question_id: "tone", header: "Tone", question: "Which tones?", multi_select: true, allow_other: false,
            options: [{ label: "Warm", description: "" }, { label: "Plain", description: "" }] }]
        }
      }
    });
    expect(body).not.toContain("data-user-input-continue");
    expect(body).not.toContain("is-focused");
    expect(count(body, "data-conversation-ask-stop")).toBe(1);
    // Risk: a line about files looks like an error to a person who attached none.
    expect(body).not.toContain("data-composer-attachment-unavailable");
  });
});

describe("the credential request", () => {
  const request: CredentialRequestRowBody = {
    kind: "credential_request",
    request_id: "r-1",
    name: "SENTRY_AUTH_TOKEN",
    provider: "Sentry",
    use: "Upload dSYMs from CI after each TestFlight build.",
    auth_kind: "bearer",
    header_name: null,
    fields: null,
    help: "Sentry → Settings → Auth Tokens.",
    help_url: "https://docs.sentry.io/account/auth-tokens/",
    replacement: null,
    state: "pending",
    credential: null,
    delivery: null
  };

  // Risk: The field hides a paste, so the owner cannot see spaces or a Bearer prefix that break
  // the key.
  it("says the length a save keeps and what it removes, never the key", () => {
    expect(pastedKeyNote("", true)).toBeNull();
    expect(pastedKeyNote("phx_abc", true)).toEqual({ text: "7 characters", removes: false });
    expect(pastedKeyNote("phx_abc  ", true)).toEqual({ text: "7 characters, removes spaces at the ends", removes: true });
    expect(pastedKeyNote(" Bearer sk_1 ", true)).toEqual({ text: '4 characters, removes spaces at the ends and the "Bearer " prefix', removes: true });
    expect(pastedKeyNote("Bearer sk_1", false)).toEqual({ text: "11 characters", removes: false });
  });

  it("has a title saying what the key is for, labelled fields, a worded help toggle, and Save held until there is a key", () => {
    const { body } = render(KeyRequestCard, { props: { request, inReview: true } });
    expect(body).toContain("Key from Sentry");
    expect(body).toContain(request.use);
    expect(body.indexOf(request.use)).toBeLessThan(body.indexOf("<form"));
    expect(body).toContain("Key name");
    expect(body).toContain("How to get a key");
    expect(body).not.toMatch(/>\?<\/button>/);
    expect(body).toMatch(/aria-expanded="true"[^>]*>[^]*>Needs a key<\/span>/);
    expect(body).toMatch(/<button type="submit"[^>]*disabled[^>]*data-need-action[^>]*>Save key</);
  });

  // Risk: a fields request renders the single API key input, so the owner cannot enter a .p8.
  it("asks a fields request for each named value, with a file picker for a file field", () => {
    const { body } = render(KeyRequestCard, {
      props: {
        inReview: true,
        request: {
          ...request,
          provider: "App Store Connect",
          auth_kind: "fields",
          fields: [{ name: "key_id", file: false }, { name: "private_key", file: true }]
        }
      }
    });
    expect(body).toMatch(/<input[^>]*type="password"[^>]*data-credential-field="key_id"/);
    expect(body).toMatch(/<input[^>]*type="file"[^>]*hidden[^>]*data-credential-field-file="private_key"/);
    expect(body).toMatch(/data-credential-field="private_key"[^>]*>Choose file</);
    expect(body).not.toContain("data-credential-secret");
    expect(body).toMatch(/<button type="submit"[^>]*disabled[^>]*data-need-action[^>]*>Save key</);
  });

  it("keeps a settled request one still row, without the ask label or the form", () => {
    const { body } = render(KeyRequestCard, {
      props: { inReview: true, request: { ...request, state: "rejected" } }
    });
    expect(body).not.toContain(">Needs a key<");
    expect(body).not.toContain("<input");
    expect(body).not.toContain("<button");
    expect(body).toMatch(new RegExp(`role="status"[^>]*>[^]*>${request.name} declined</span>`));
    expect(body).not.toContain("Rejected");
  });
});

describe("answering a question from the keyboard", () => {
  it("picks the option a number key names, and nothing for any other key", () => {
    const question = { options: [{ label: "Soft shapes", description: "" }, { label: "Line art", description: "" }] };
    expect(userInputOptionForKey(question, "1")).toBe("Soft shapes");
    expect(userInputOptionForKey(question, "2")).toBe("Line art");
    expect(userInputOptionForKey(question, "3")).toBeNull();
    expect(userInputOptionForKey(question, "0")).toBeNull();
    expect(userInputOptionForKey(question, "a")).toBeNull();
    expect(userInputOptionForKey(undefined, "1")).toBeNull();
  });
});

describe("the ask shell", () => {
  it("marks its root so the composer's box gives up its own plane, and draws no reply strip it cannot wire", () => {
    const { body } = render(PermissionAskCard, { props: { ask, onAnswer: () => {}, onCancelTurn: () => {} } });
    expect(body).toContain("data-ask-shell");
    expect(body).toContain('data-ask-kind="permission"');
    expect(body).not.toContain("cv-ask-reply");
  });
});

describe("an own answer written in the composer", () => {
  const single = { question_id: "style", header: "Style", question: "Which?", multi_select: false, allow_other: true, options: [{ label: "Soft shapes", description: "" }] };
  const multi = { ...single, question_id: "tone", multi_select: true };

  it("clears an offered message only when the answer actually sent those words", async () => {
    const { initialUserInputDraft, rememberUserInputDraft, finishUserInputDraft, recallUserInputDraft, declineLosesAnswer, emptyUserInputDraft, toggleUserInputChoice, withOwnAnswer } = await import("../src/lib/conversation/userInput");
    const { textDraft } = await import("../src/lib/conversation/composerDraft");
    tabStorage();
    const message = textDraft("reply");
    message.text = "Check on mobile";
    const request = { requestId: "style-question", questions: [single] };
    const offered = initialUserInputDraft(request, null, message.text, []);
    rememberUserInputDraft("chat", offered);
    finishUserInputDraft("chat", request, { style: { answers: ["Ink"] } }, "reply");
    expect(message.text).toBe("Check on mobile");
    expect(recallUserInputDraft("chat", request)).toBeNull();

    // Decline asks first only when it throws an answer away. The offered message is not one.
    const later = { ...single, question_id: "later" };
    const loses = (draft: typeof offered.draft, files: Parameters<typeof declineLosesAnswer>[2] = [], borrowed: Parameters<typeof declineLosesAnswer>[3]["files"] = []) =>
      declineLosesAnswer([single, later], draft, files, { words: offered.inheritedText, files: borrowed });
    expect(loses(emptyUserInputDraft())).toBe(false);
    expect(loses(offered.draft)).toBe(false);
    expect(loses(withOwnAnswer(offered.draft, single, "  "))).toBe(false);
    expect(loses(withOwnAnswer(offered.draft, single, "Check on mobile and desktop"))).toBe(true);
    expect(loses(withOwnAnswer(offered.draft, later, "Check on mobile"))).toBe(true);
    expect(loses(toggleUserInputChoice(offered.draft, later, "Soft shapes"))).toBe(true);
    // The box holds a borrowed file as an upload. The answer names it as a piece once it is ready.
    const held = { id: 1, fileKey: "held-file", uploadId: "follow-up", fileName: "notes.txt", byteCount: 5, mediaType: "text/plain", destination: { kind: "conversation" as const, id: "chat", expected_conversation_id: "chat" }, phase: "ready" as const, receivedBytes: 5 };
    const piece = { piece: "attachment_upload" as const, upload_id: "follow-up" };
    expect(loses(offered.draft, [piece], [held])).toBe(false);
    expect(loses(offered.draft, [{ ...held, uploadId: undefined, phase: "uploading" }], [held])).toBe(false);
    expect(loses(offered.draft, [piece, { ...piece, upload_id: "answer" }], [held])).toBe(true);
    expect(loses(offered.draft, [{ ...held, fileKey: "other-file", uploadId: "answer" }], [held])).toBe(true);

    // A decline sends no words, so the offered message stays and the question's draft goes.
    rememberUserInputDraft("chat", offered);
    finishUserInputDraft("chat", request, {}, "reply");
    expect(message.text).toBe("Check on mobile");
    expect(recallUserInputDraft("chat", request)).toBeNull();

    rememberUserInputDraft("chat", offered);
    finishUserInputDraft("chat", request, { style: { answers: ["Check on mobile"] } }, "reply");
    expect(message.text).toBe("");
  });

  it("replaces a chosen option on a single-answer question, and is the answer sent", async () => {
    const { withOwnAnswer, toggleUserInputChoice, emptyUserInputDraft, completeUserInputAnswers } = await import("../src/lib/conversation/userInput");
    const chosen = toggleUserInputChoice(emptyUserInputDraft(), single, "Soft shapes");
    const own = withOwnAnswer(chosen, single, "Hand-drawn ink");
    expect(own.selected.style).toEqual([]);
    expect(completeUserInputAnswers(own, [single])).toEqual({ style: { answers: ["Hand-drawn ink"] } });
    expect(completeUserInputAnswers(withOwnAnswer(own, single, ""), [single])).toBeNull();
  });

  it("joins the chosen options on a multi-answer question", async () => {
    const { withOwnAnswer, toggleUserInputChoice, emptyUserInputDraft, completeUserInputAnswers } = await import("../src/lib/conversation/userInput");
    const chosen = toggleUserInputChoice(emptyUserInputDraft(), multi, "Soft shapes");
    expect(completeUserInputAnswers(withOwnAnswer(chosen, multi, "Warm"), [multi])).toEqual({ tone: { answers: ["Soft shapes", "Warm"] } });
  });

  it("keeps attachment-only answers with their question and refuses files for an exact-choice question", async () => {
    // A late reply takes only the answer's own files out of a box that holds the next draft.
    const { finishUserInputDraft } = await import("../src/lib/conversation/userInput");
    const { openAttachmentDraft, publishAttachmentDraft } = await import("../src/lib/conversation/attachmentUploads/uploads");
    const upload = (id: number, uploadId?: string) => ({ id, uploadId, fileName: `${id}.png`, byteCount: 1, mediaType: "image/png", destination: { kind: "conversation" as const, id: "c", expected_conversation_id: "c" }, phase: "ready" as const, receivedBytes: 1 });
    const next = [upload(1, "sent"), upload(2, "next"), upload(3)];
    publishAttachmentDraft("next", next);
    finishUserInputDraft("c", {requestId: "previous", questions: [single]}, {}, "next");
    expect(openAttachmentDraft("next")).toEqual(next);
    finishUserInputDraft("c", {requestId: "previous", questions: [single]}, { style: { answers: [], attachments: [{ piece: "attachment_upload", upload_id: "sent" }] } }, "next");
    expect(openAttachmentDraft("next")).toEqual(next.slice(1));
    const { completeUserInputAnswers, emptyUserInputDraft, toggleUserInputChoice } = await import("../src/lib/conversation/userInput");
    const file = { piece: "attachment_upload" as const, upload_id: "notes" };
    const second = { ...single, question_id: "proof" };
    const selected = toggleUserInputChoice(emptyUserInputDraft(), second, "Soft shapes");
    expect(completeUserInputAnswers(selected, [single, second], { style: [file] })).toEqual({
      style: { answers: [], attachments: [file] }, proof: { answers: ["Soft shapes"] }
    });
    expect(completeUserInputAnswers(selected, [{ ...single, allow_other: false }, second], { style: [file] })).toBeNull();
    expect(completeUserInputAnswers(selected, [single, second])).toBeNull();
  });

  it("is written in the composer when the panel is docked over it: no second field, a row that says where", () => {
    const { body } = render(UserInputQuestionPanel, {
      props: { messageKey: "question-conversation", uploadDestination: { kind: "conversation", id: "question-conversation", expected_conversation_id: "question-conversation" }, request: { requestId: "q-own", questions: [single] }, ownAnswer: "", onSubmit: () => {} }
    });
    expect(body).not.toContain("data-user-input-other");
    expect(body).not.toContain("data-user-input-own");
    expect(body).not.toContain("data-user-input-continue");
    const alone = render(UserInputQuestionPanel, { props: { messageKey: "question-conversation", uploadDestination: { kind: "conversation", id: "question-conversation", expected_conversation_id: "question-conversation" }, request: { requestId: "q-own", questions: [single] }, onSubmit: () => {} } }).body;
    expect(alone).toContain("data-user-input-other");
  });
});

it("restores later-question file references to their own question and refuses a replaced request", async () => {
  const { rememberUserInputDraft, recallUserInputDraft, clearUserInputDraft, initialUserInputDraft, userInputUploadDraftKey } = await import("../src/lib/conversation/userInput");
  const stored = tabStorage();
  const question = { question_id: "first", header: "First", question: "Which?", options: [], multi_select: false, allow_other: true };
  const request = { requestId: "request-one", questions: [question, { ...question, question_id: "later" }] };
  rememberUserInputDraft("conversation-one", {requestId: request.requestId, step: 1,
    draft: { selected: {}, other: { later: "Use this binary" } },
    attachmentsByQuestion: { later: [{piece:"attachment_upload",upload_id:"later-file"},JSON.parse('{"piece":"image","data":"legacy-bytes-must-not-enter-text-store","media_type":"image/png"}')] }});
  const restored = recallUserInputDraft("conversation-one", request)!;
  const initialized = initialUserInputDraft(request, restored, "outer active words", []);
  expect(initialized.step).toBe(1);
  const fresh = initialUserInputDraft({...request, requestId:"fresh"}, null, "Keep my current draft", [{piece:"attachment_upload",upload_id:"current-file"}]);
  expect(fresh.draft.other.first).toBe("Keep my current draft");
  expect(fresh.attachmentsByQuestion.first).toEqual([{piece:"attachment_upload",upload_id:"current-file"}]);
  // A question that takes words only never borrows the follow-up's file, or the person must remove it.
  const wordsOnly = initialUserInputDraft({requestId:"words", questions:[{...question, text_only:true as const}]}, null, "Keep my current draft", [{piece:"attachment_upload",upload_id:"current-file"}]);
  expect(wordsOnly.draft.other.first).toBe("Keep my current draft");
  expect(wordsOnly.attachmentsByQuestion).toEqual({});
  const { rememberDraftUploads, recallDraftUploads } = await import("../src/lib/conversation/attachmentUploads/localSends");
  const { restoredPendingUploads } = await import("../src/lib/conversation/attachmentUploads/pieces");
  const destination = {kind:"conversation" as const,id:"conversation-one",expected_conversation_id:"conversation-one"};
  rememberDraftUploads(userInputUploadDraftKey("composer", "conversation-one", request.requestId, "later"), [{id:2,fileName:"interrupted-later.bin",byteCount:33,mediaType:"application/octet-stream",destination,phase:"uploading",receivedBytes:12,uploadId:"pending-later"}]);
  const activeId = request.questions[initialized.step].question_id;
  const recovered = restoredPendingUploads(initialized.attachmentsByQuestion[activeId], destination, recallDraftUploads(userInputUploadDraftKey("composer", "conversation-one", request.requestId, activeId)));
  expect(activeId).toBe("later");
  expect(recovered.find((file) => file.fileName === "interrupted-later.bin")).toMatchObject({phase:"interrupted",uploadId:"pending-later"});
  expect(recallDraftUploads(userInputUploadDraftKey("composer", "conversation-one", "replacement", activeId))).toEqual([]);
  expect(recallDraftUploads(userInputUploadDraftKey("composer", "conversation-one", request.requestId, "first"))).toEqual([]);
  expect(restored.step).toBe(1);
  expect(restored.attachmentsByQuestion.first).toEqual([]);
  expect(restored.attachmentsByQuestion.later).toEqual([{piece:"attachment_upload",upload_id:"later-file"}]);
  expect(restored.draft.other.later).toBe("Use this binary");
  // The first question on its own is empty, but a decline would still lose the later one's words and file.
  const { declineLosesAnswer, emptyUserInputDraft, reviewUploadDraftKey, savedAnswerFiles } = await import("../src/lib/conversation/userInput");
  const nothingBorrowed = { words: restored.inheritedText, files: [] };
  expect(declineLosesAnswer(request.questions, restored.draft, [], nothingBorrowed)).toBe(true);
  expect(declineLosesAnswer(request.questions, emptyUserInputDraft(), Object.values(restored.attachmentsByQuestion).flat(), nothingBorrowed)).toBe(true);
  // Chat and Review each find a file that only the other one saved for this answer.
  const savedFor = (requestId: string) => savedAnswerFiles("composer", "conversation-one", { ...request, requestId });
  expect(savedFor(request.requestId).map((file) => file.fileName)).toEqual(["interrupted-later.bin"]);
  rememberDraftUploads(reviewUploadDraftKey("conversation-one", "in-review", "later"), [{id:3,fileKey:"review-file",fileName:"review.txt",byteCount:5,mediaType:"text/plain",destination,phase:"ready",receivedBytes:5,uploadId:"from-review"}]);
  expect(savedFor("in-review").map((file) => file.uploadId)).toEqual(["from-review"]);
  expect(declineLosesAnswer(request.questions, emptyUserInputDraft(), savedFor("in-review"), nothingBorrowed)).toBe(true);
  expect(savedFor("nothing-saved")).toEqual([]);
  // A words-only question takes the unsent message's files from that message's own draft. Edit can have
  // restored one after a reload, when an earlier hold of the question knew only the first.
  const { withMissingUploads } = await import("../src/lib/conversation/attachmentUploads/uploads");
  const draftFile = (id: number, name: string) => ({id,fileKey:"key-"+name,fileName:name,byteCount:5,mediaType:"text/plain",destination,phase:"ready" as const,receivedBytes:5,uploadId:"upload-"+name});
  const names = (files: readonly { fileName: string }[]) => files.map((file) => file.fileName);
  const drafted = (...files: ReturnType<typeof draftFile>[]) => { rememberDraftUploads("composer", files); return recallDraftUploads("composer"); };
  const unsent = draftFile(1, "unsent.txt"), edited = draftFile(1, "edited.txt");
  const taken = withMissingUploads([unsent], drafted(unsent, edited));
  expect(names(taken)).toEqual(["unsent.txt", "edited.txt"]);
  // Both had the local number 1. Each keeps its own upload, and the recalled one still waits for its check.
  expect(new Set(taken.map((file) => file.id)).size).toBe(2);
  expect(taken[0]).toBe(unsent);
  expect(taken[1]).toMatchObject({uploadId:"upload-edited.txt",phase:"validating"});
  // The same draft again adds nothing, and neither does one that lost the file to a removal or a send.
  expect(withMissingUploads(taken, drafted(unsent, edited))).toBe(taken);
  const before = [unsent];
  expect(withMissingUploads(before, drafted(unsent))).toBe(before);
  expect(withMissingUploads([], drafted())).toEqual([]);
  const { openAttachmentDraft, publishAttachmentDraft, removeDraftUploads } = await import("../src/lib/conversation/attachmentUploads/uploads");
  const { finishUserInputDraft } = await import("../src/lib/conversation/userInput");
  const firstKey = userInputUploadDraftKey("composer", "conversation-one", request.requestId, "first");
  const laterKey = userInputUploadDraftKey("composer", "conversation-one", request.requestId, "later");
  publishAttachmentDraft("composer", taken);
  publishAttachmentDraft(firstKey, [taken[0]]);
  publishAttachmentDraft(laterKey, [draftFile(1, "later.txt")]);
  publishAttachmentDraft("proposal:t:p1", [draftFile(1, "one.txt")]);
  publishAttachmentDraft("proposal:t:p2", [draftFile(1, "two.txt")]);
  expect(names(openAttachmentDraft(laterKey))).toEqual(["later.txt"]);
  finishUserInputDraft("conversation-one", request, {first:{answers:["Yes"]}}, "composer");
  expect(names(openAttachmentDraft("composer"))).toEqual(["unsent.txt", "edited.txt"]);
  expect(openAttachmentDraft(firstKey)).toEqual([]);
  expect(openAttachmentDraft(laterKey)).toEqual([]);
  expect(names(openAttachmentDraft("proposal:t:p1"))).toEqual(["one.txt"]);
  expect(names(openAttachmentDraft("proposal:t:p2"))).toEqual(["two.txt"]);
  const second = userInputUploadDraftKey("composer", "conversation-one", "second", "first");
  publishAttachmentDraft(second, [...taken]);
  removeDraftUploads([unsent]);
  finishUserInputDraft("conversation-one", request, {first:{answers:[],attachments:[{piece:"attachment_upload",upload_id:"upload-edited.txt"}]}}, "composer");
  expect(openAttachmentDraft(second)).toEqual([]);
  expect(recallDraftUploads("composer")).toEqual([]);
  expect([...stored.values()].join("")).not.toContain("legacy-bytes");
  expect(recallUserInputDraft("conversation-one", {...request, requestId:"replacement"})).toBeNull();
  expect(recallUserInputDraft("replacement-conversation", request)).toBeNull();
  expect(recallDraftUploads(userInputUploadDraftKey("composer", "replacement-conversation", request.requestId, activeId))).toEqual([]);
  clearUserInputDraft("conversation-one", request.requestId);
  expect(recallUserInputDraft("conversation-one", request)).toBeNull();
});
