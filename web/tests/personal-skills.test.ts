import { expect, it, vi } from "vitest";
import { fetchJson } from "../src/lib/api";
import { mutateJson } from "../src/lib/mutate";
import { skillChoices } from "../src/lib/personalSkills.svelte";

vi.mock("../src/lib/api", () => ({ fetchJson: vi.fn() }));
vi.mock("../src/lib/mutate", () => ({ mutateJson: vi.fn() }));

it("a late preview cannot change the text or the version selected for replacement", async () => {
  const skill = { name: "notes", description: "Summarize", files: [], agents: ["Codex"] };
  const laptop = { ...skill, machine_id: "one", id: "a", computer: "Laptop", revision: "first" };
  const desk = { ...skill, machine_id: "two", id: "b", computer: "Desk", revision: "second" };
  const saved = { ...skill, revision: "old", computer: "Home" };
  const choices = skillChoices({ mine: [saved], found: [laptop, desk, { ...desk, revision: "old" }], away: [] });
  expect(choices).toHaveLength(1);
  const choice = choices[0]!;
  expect(choice.versions).toEqual([laptop, desk]);
  expect(choice.simple).toBe(false);
  vi.mocked(fetchJson).mockResolvedValueOnce({ text: "Saved text" });
  await choice.show(saved);
  expect(fetchJson).toHaveBeenLastCalledWith("/api/personal-skills/saved/notes?revision=old");
  expect(choice.text).toBe("Saved text");
  let reply!: (result: { text: string }) => void;
  vi.mocked(fetchJson).mockReturnValueOnce(new Promise(resolve => { reply = resolve; })).mockResolvedValueOnce({ text: "From Desk" });
  const slow = choice.show(laptop);
  await choice.show(desk);
  choice.pick(true);
  reply({ text: "From Laptop" });
  await slow;
  expect(choice.text).toBe("From Desk");
  await choice.copy();
  expect(mutateJson).toHaveBeenCalledWith("/api/personal-skills/copy", {
    method: "POST", body: { machine_id: "two", id: "b", revision: "second", replace_revision: "old" }
  });
});
