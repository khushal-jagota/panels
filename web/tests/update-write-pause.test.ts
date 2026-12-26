import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { createUpdateWritePause, updateRefusal } from "../src/lib/updates/writePause";
import { updateNeedsPolling } from "../src/lib/updates/logic/presentation";
import type { UpdateStatus } from "../src/lib/updates/contracts";

vi.mock("../src/lib/updates/handoff", () => ({
  isUpdateScreenReplacement: vi.fn(() => false),
  retainRefusedWrite: vi.fn(async () => "retained-action"),
  settleRefusedWrite: vi.fn(async () => {})
}));

function status(update: Partial<UpdateStatus> = {}): UpdateStatus {
  return { writes_admitted: true, app_sha: "old", attempt: null, ...update } as UpdateStatus;
}

describe("update write admission", () => {
  it("holds while the server pauses writes, then opens newer screens before it resumes", async () => {
    const pause = createUpdateWritePause();
    expect(pause.observe(status({ writes_admitted: false, write_pause_reason: "move" }), false)).toBeNull();
    expect(get(pause.state)).toEqual({ blocked: true, reason: "move" });
    const resumed = vi.fn();
    const waiting = pause.wait().then(resumed);
    expect(pause.observe(status({ app_sha: "new" }), true)).toBe("reload");
    expect(get(pause.state)).toEqual({ blocked: true, reason: "screens" });
    await Promise.resolve();
    expect(resumed).not.toHaveBeenCalled();
    expect(pause.observe(status({ app_sha: "new" }), false)).toBe("recover");
    await waiting;
    expect(resumed).toHaveBeenCalledOnce();
  });

  // Risk: A refusal after a status read that said admitted must make the status poll, or the
  // 'Panels is updating' screen gets stuck.
  it("polls after a refusal that follows an admitted status, and the next read resumes", () => {
    const pause = createUpdateWritePause();
    const admitted = status({ state: "up_to_date", machines: [] } as Partial<UpdateStatus>);
    pause.observe(admitted, false);
    expect(updateNeedsPolling(admitted, false, get(pause.state).blocked)).toBe(false);
    pause.refuse("update_in_progress");
    expect(updateNeedsPolling(admitted, false, get(pause.state).blocked)).toBe(true);
    pause.observe(undefined, false);
    expect(get(pause.state).blocked).toBe(true);
    expect(pause.observe(admitted, false)).toBe("recover");
    expect(get(pause.state)).toEqual({ blocked: false, reason: null });
  });

  it("cancels a waiting write without ending the pause", async () => {
    const pause = createUpdateWritePause();
    pause.refuse("update_in_progress");
    const controller = new AbortController();
    const waiting = pause.wait(controller.signal);
    controller.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
    expect(get(pause.state).blocked).toBe(true);
  });

  it("requires explicit middleware proof rather than replaying domain or unrelated refusals", async () => {
    const response = (code: string, status: number, proved = false) => new Response(JSON.stringify({ error: { code } }), {
      status, headers: proved ? { "X-Panels-Write-Admitted": "false" } : {}
    });
    expect(await updateRefusal(response("update_in_progress", 503))).toBeNull();
    expect(await updateRefusal(response("validation", 409, true))).toBeNull();
    expect(await updateRefusal(response("screens_outdated", 409, true))).toBe("screens_outdated");
    expect(await updateRefusal(response("update_in_progress", 503, true))).toBe("update_in_progress");
  });
});

it("retains an upload refused at cutover and resumes it only after admission, without replaying an uncertain result", async () => {
  const { clientFetch } = await import("../src/lib/clientIdentity");
  const { observeUpdateAdmission, updatePause } = await import("../src/lib/updates/writePause");
  const { retainRefusedWrite, settleRefusedWrite } = await import("../src/lib/updates/handoff");
  observeUpdateAdmission(status(), false);
  vi.stubGlobal("document", { querySelector: () => ({ content: "old" }) });
  const body = new Blob(["file data"]);
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "update_in_progress" } }), { status: 503, headers: { "X-Panels-Write-Admitted": "false" } }))
    .mockRejectedValueOnce(new Error("connection lost"));
  vi.stubGlobal("fetch", request);
  const pending = clientFetch("/api/uploads", { method: "POST", body });
  await vi.waitFor(() => expect(get(updatePause).blocked).toBe(true));
  expect(request).toHaveBeenCalledTimes(1);
  expect(retainRefusedWrite).toHaveBeenCalledWith("/api/uploads", expect.objectContaining({ body }));
  observeUpdateAdmission(status(), false);
  await expect(pending).rejects.toThrow("connection lost");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]?.body).toBe(body);
  expect(settleRefusedWrite).toHaveBeenCalledWith("retained-action");

  // A destructive confirmation cannot survive the same refusal or a later screen replacement.
  vi.mocked(retainRefusedWrite).mockClear();
  request.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "update_in_progress" } }),
    { status: 503, headers: { "X-Panels-Write-Admitted": "false" } }));
  const remove = () => clientFetch("/api/tickets/sample?confirmation=sample&force=true", { method: "DELETE" });
  expect((await remove()).status).toBe(503);
  expect((await remove()).status).toBe(503);
  observeUpdateAdmission(status(), false);
  expect(request).toHaveBeenCalledTimes(3);
  expect(retainRefusedWrite).not.toHaveBeenCalled();

  // Risk: a held sign-out stops staff on a machine after the person left. A pasted code is a secret.
  const signIn = "/api/conversation/backends/claude/sign-in";
  for (const [method, path] of [["DELETE", signIn], ["POST", signIn], ["POST", `${signIn}/s1/return-url`]] as const) {
    request.mockClear();
    request.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "screens_outdated" } }),
      { status: 409, headers: { "X-Panels-Write-Admitted": "false" } }));
    const send = () => clientFetch(`${path}?machine_id=mac`, { method });
    for (const answer of [await send(), await send()])
      expect((await answer.json()).error.message).toBe("Wait for the update to finish, then try again.");
    observeUpdateAdmission(status(), false);
    expect(request).toHaveBeenCalledTimes(1);
  }

  // Risk: a decision kept here too has two senders, and a second one with no answer shows as a problem.
  request.mockClear();
  request.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "update_in_progress" } }),
    { status: 503, headers: { "X-Panels-Write-Admitted": "false" } })).mockResolvedValueOnce(new Response("{}"));
  // All that the outbox holds says so on the request.
  const { fetchJson } = await import("../src/lib/api");
  const kept = fetchJson("/api/tickets/sample/decision-operations/one", { method: "POST", body: {}, keptInOutbox: true });
  await vi.waitFor(() => expect(get(updatePause).blocked).toBe(true));
  observeUpdateAdmission(status(), false);
  await kept;
  // A paused message and its edit must not acquire a second sender across an update.
  const { postOwnerSend } = await import("../src/lib/conversation/ownerSend");
  const { discardHeldPrompt } = await import("../src/lib/conversation/wire");
  for (const submit of [
    () => postOwnerSend("/api/tickets/sample/conversation/send", {
      sender_message_id: "one", sent_at_unix_milliseconds: 1, conversation_id: null,
      sender_label: "owner", mode: "queue", content: [{ piece: "text", text: "One message" }]
    }),
    () => discardHeldPrompt("chat", "one", "withdraw-once")
  ]) {
    request.mockClear();
    request.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "update_in_progress" } }),
      { status: 503, headers: { "X-Panels-Write-Admitted": "false" } })).mockResolvedValueOnce(new Response("{}"));
    const pending = submit();
    await vi.waitFor(() => expect(get(updatePause).blocked).toBe(true));
    observeUpdateAdmission(status(), false);
    await pending;
    expect(request).toHaveBeenCalledTimes(2);
  }
  expect(retainRefusedWrite).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllGlobals());

// Progress uploads use XHR rather than fetch. The existing composer tests mock this adapter.
it("keeps the progress-upload transport behind the same admission and explicit-refusal boundary", async () => {
  const { attachmentUploadAdapter } = await import("../src/lib/conversation/attachmentUploads/adapter");
  const { observeUpdateAdmission, updatePause } = await import("../src/lib/updates/writePause");
  observeUpdateAdmission(status(), false);
  vi.stubGlobal("document", { querySelector: () => ({ content: "old" }) });
  const sent: Blob[] = [];
  class UploadRequest {
    upload = {};
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    status = 200;
    responseText = "{}";
    open() {}
    setRequestHeader() {}
    getResponseHeader() { return this.status === 503 ? "false" : null; }
    abort() { this.onabort?.(); }
    send(file: Blob) {
      sent.push(file);
      this.status = sent.length === 1 ? 503 : 200;
      this.responseText = JSON.stringify(this.status === 503 ? { error: { code: "update_in_progress" } } : { upload_id: "upload" });
      this.onload?.();
    }
  }
  vi.stubGlobal("XMLHttpRequest", UploadRequest);
  const file = new File(["upload bytes"], "attachment.bin");
  const pending = attachmentUploadAdapter.transfer("upload", file, new AbortController().signal, vi.fn());
  await vi.waitFor(() => expect(get(updatePause).blocked).toBe(true));
  expect(sent).toEqual([file]);
  observeUpdateAdmission(status(), false);
  await expect(pending).resolves.toMatchObject({ upload_id: "upload" });
  expect(sent).toEqual([file, file]);
  // A refusal says the server's own words, in each shape that the server answers with.
  for (const [body, words] of [
    ['{"detail":"The disk is full."}', "The disk is full."],
    ['{"error":{"code":"not_found","message":"No such Ticket."}}', "No such Ticket."],
    ["Internal Server Error", "Internal Server Error"],
    ["word ".repeat(200), `${"word ".repeat(40).trim()}…`],
    ["<html>Bad gateway</html>", "File upload failed."],
    ['{"detail":[{"msg":"Input should be a valid dictionary"}]}', "File upload failed."]
  ]) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 500 })));
    await expect(attachmentUploadAdapter.status("upload")).rejects.toThrow(new Error(words));
  }
});

it("keeps a refused action in the handoff when renderer replacement aborts its caller", async () => {
  const { clientFetch } = await import("../src/lib/clientIdentity");
  const { noteUpdateRefusal, observeUpdateAdmission } = await import("../src/lib/updates/writePause");
  const { isUpdateScreenReplacement, retainRefusedWrite, settleRefusedWrite } = await import("../src/lib/updates/handoff");
  vi.mocked(isUpdateScreenReplacement).mockReturnValue(true);
  noteUpdateRefusal("screens_outdated");
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const controller = new AbortController();
  const pending = clientFetch("/api/example", { method: "POST", body: "kept action", signal: controller.signal });
  await vi.waitFor(() => expect(retainRefusedWrite).toHaveBeenCalled());
  controller.abort(new Error("renderer replaced"));
  await expect(pending).rejects.toThrow("renderer replaced");
  expect(request).not.toHaveBeenCalled();
  expect(settleRefusedWrite).not.toHaveBeenCalled();
  // A credential write waits in memory only, because storing it for replay would keep a saved
  // secret.
  vi.mocked(retainRefusedWrite).mockClear();
  for (const path of ["/api/credentials/requests/r1/save", "/api/credentials", "/api/connections/keys", "/api/connections/sign-ins"]) {
    const secret = new AbortController();
    const credential = clientFetch(path, { method: "POST", body: "{\"value\":\"secret\"}", signal: secret.signal });
    await Promise.resolve();
    secret.abort(new Error("renderer replaced"));
    await expect(credential).rejects.toThrow("renderer replaced");
  }
  // An email must not go out hours after the press.
  const send = await clientFetch("/api/tickets/t_1/drafts/send", { method: "POST", body: "{}" });
  expect((await send.json()).error).toMatchObject({ code: "update_in_progress", message: expect.stringContaining("Nothing was sent") });
  expect(request).not.toHaveBeenCalled();
  expect(retainRefusedWrite).not.toHaveBeenCalled();
  vi.mocked(isUpdateScreenReplacement).mockReturnValue(false);
  observeUpdateAdmission(status(), false);
});

// Risk: POST snapshots do not reach the server while the browser holds writes.
it("dispatches navigation body reads while writes and renderer replacement are paused", async () => {
  const { clientFetch } = await import("../src/lib/clientIdentity");
  const { noteUpdateRefusal, observeUpdateAdmission, updatePause } = await import("../src/lib/updates/writePause");
  const { isUpdateScreenReplacement, retainRefusedWrite } = await import("../src/lib/updates/handoff");
  noteUpdateRefusal("screens_outdated");
  vi.mocked(isUpdateScreenReplacement).mockReturnValue(true);
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", request);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1000);
  try {
    await clientFetch("/api/navigation/view/snapshot", { method: "POST", body: "{}", signal: controller.signal });
    expect(request).toHaveBeenCalledOnce();
    expect(retainRefusedWrite).not.toHaveBeenCalled();
    expect(get(updatePause).blocked).toBe(true);
  } finally {
    clearTimeout(timeout);
    vi.mocked(isUpdateScreenReplacement).mockReturnValue(false);
    observeUpdateAdmission(status(), false);
  }
});
