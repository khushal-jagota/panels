import { fetchJson } from "../src/lib/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationWireError, readBackends } from "../src/lib/conversation/wire";

afterEach(() => vi.unstubAllGlobals());

async function refusal(body: string, status: number): Promise<ConversationWireError> {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
  const error = await readBackends().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ConversationWireError);
  return error as ConversationWireError;
}

describe("a refusal says the server's own sentence", () => {
  it("shows both error shapes and plain text on chat and ordinary requests", async () => {
    const message = "This machine is not connected to Panels.";
    for (const body of [JSON.stringify({ detail: message }), JSON.stringify({ error: { message } }), message]) {
      expect(await refusal(body, 422)).toMatchObject({ message, status: 422 });
      await expect(fetchJson("/api/refused")).rejects.toMatchObject({ message, status: 422 });
    }
  });
  it("falls back to the status only when the server said nothing readable", async () => {
    expect((await refusal("<html>bad gateway</html>", 502)).message).toBe("The server answered 502.");
    expect((await refusal(JSON.stringify({ error: { message: "" } }), 400)).message).toBe("The server answered 400.");
  });
});
