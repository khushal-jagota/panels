import { expect, it } from "vitest";
import { conversationFileMediaType } from "../src/lib/conversation/pendingFiles";

it("takes a log file as text like a .txt", () => {
  expect(conversationFileMediaType("ci-run.log")).toBe("text/plain");
});
