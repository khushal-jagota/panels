import { beforeEach, expect, it, vi } from "vitest";
import {
  closeUnchangedEdits, editStartingFile, saveStartingFile, startingFileEdit
} from "../src/lib/settings/startingFileEdits.svelte";

// Risk: a save renames or overwrites a file that somebody else changed, or a failed save loses the text.
const sent = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/mutate", () => ({ mutateJson: sent, mutateJsonAndWaitForScreen: sent }));

const file = { path: "guide/two words.md", read_when: "At the start", text: "Plant trees.\n" };

beforeEach(() => { sent.mockReset(); });

it("sends only the changed fields with what the person started from", async () => {
  editStartingFile("worker-type:coding", file);
  startingFileEdit("worker-type:coding", file.path)!.next.path = "guide/trees.md";
  await saveStartingFile("worker-type:coding", file.path);
  expect(sent).toHaveBeenCalledWith("/api/starting-files/worker-type%3Acoding/guide/two%20words.md", {
    method: "PATCH", body: { path: "guide/trees.md", edited_from: { path: file.path } }
  });
  expect(startingFileEdit("worker-type:coding", file.path)).toBeUndefined();
});

it("keeps the text of a failed save when the person leaves the page", async () => {
  sent.mockRejectedValue(new Error("refused"));
  editStartingFile("worker", null);
  Object.assign(startingFileEdit("worker", null)!.next, { path: "trees.md", text: "Long text" });
  editStartingFile("worker", file);
  await saveStartingFile("worker", null);
  closeUnchangedEdits("worker");
  expect(startingFileEdit("worker", null)).toMatchObject({ next: { text: "Long text" }, saving: false });
  expect(startingFileEdit("worker", file.path)).toBeUndefined();
});
