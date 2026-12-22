// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { describe, expect, it, vi } from "vitest";
import SettingsSkillSections from "../src/components/settings/SettingsSkillSections.svelte";
import { PlannerFetchError } from "../src/lib/api";
import { saveFields } from "../src/lib/settings/saveEdit";
import { CHANGED_ELSEWHERE } from "../src/lib/settings/saveFailure";
import { splitSkillFrontmatter } from "../src/lib/settings/skillFrontmatter";

// Live skill bodies begin with one or two copies of their frontmatter, so every leading copy must
// be hidden.
const copy = '---\nname: "panels-manager"\ndescription: "Supervise one Manager."\n---\n';

describe("splitSkillFrontmatter", () => {
  it("hides every leading copy, and a late save names the text that was opened", async () => {
    const stored = `\n${copy}\n${copy}\n# Manager\n\nYou supervise.\n`;
    const { frontmatter, body } = splitSkillFrontmatter(stored);
    expect(body).toBe("# Manager\n\nYou supervise.\n");
    expect(frontmatter + body).toBe(stored);

    // Risk: another save arrives while the editor is open. A save that names the arrived text
    // passes the server check and removes that text without a warning.
    const skill = (markdown_body: string) => ({ name: "panels-manager", description: "Supervise.", markdown_body });
    const live = new SvelteMap([["skill", skill(stored)]]);
    const onSave = vi.fn().mockRejectedValue(new PlannerFetchError("Reload it.", "revision_conflict", { status: 409 }));
    const props = {
      get skill() { return live.get("skill")!; },
      rowIdPrefix: "agents:manager", descriptionAriaLabel: "Description", bodyAriaLabel: "Body", bodyPlaceholder: "", onSave
    };
    const page = mount(SettingsSkillSections, { target: document.body, props });
    const button = (label: string) => [...document.querySelectorAll("button")].filter((item) => item.textContent === label).at(-1)!;
    flushSync();
    button("Edit").click();
    flushSync();
    const editor = document.querySelector("textarea")!;
    editor.value = "# Typed\n";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    live.set("skill", skill("\n# Newer\n"));
    flushSync();
    button("Save").click();
    await expect.poll(() => document.body.textContent).toContain(CHANGED_ELSEWHERE);
    expect(document.body.textContent).not.toContain("Reload it.");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("markdown_body", `${frontmatter}# Typed\n`, stored);
    // Risk: Escape or another page drops the typed text, or the kept text saves over the newer skill.
    document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    flushSync();
    expect(document.querySelector("textarea")!.value).toBe("# Typed\n");
    await unmount(page);
    const again = mount(SettingsSkillSections, { target: document.body, props });
    flushSync();
    expect(document.querySelector("textarea")!.value).toBe("# Typed\n");
    button("Save").click();
    await expect.poll(() => onSave.mock.calls.length).toBe(2);
    expect(onSave).toHaveBeenLastCalledWith("markdown_body", `${frontmatter}# Typed\n`, stored);
    await unmount(again);

    // Risk: a form with several fields sends one that the person did not change, and that puts back
    // the old value of an edit by somebody else.
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await saveFields("/api/machines/m1", { name: "Home", color: "sand" }, { name: "Home", color: "jade" });
    const sent = fetch.mock.calls.find(([path]) => path === "/api/machines/m1")!;
    expect(JSON.parse(String(sent[1]!.body))).toEqual({ color: "sand", edited_from: { color: "jade" } });
    vi.unstubAllGlobals();
  });

  it("leaves a body without frontmatter as it is, past its blank opening lines", () => {
    const { frontmatter, body } = splitSkillFrontmatter("\n# Worker\n\n---\nname: later\n---\n");
    expect(frontmatter).toBe("\n");
    expect(body).toBe("# Worker\n\n---\nname: later\n---\n");
  });

  it("keeps an opening Markdown rule that is not frontmatter", () => {
    for (const stored of ["---\nSome prose.\n---\nMore.", "---\nname: unclosed\n# Heading", "---\n---\nText"]) {
      expect(splitSkillFrontmatter(stored)).toEqual({ frontmatter: "", body: stored });
    }
  });

  it("reads Windows line endings and a body that is only frontmatter", () => {
    expect(splitSkillFrontmatter("---\r\nname: x\r\n---\r\n\r\nBody").body).toBe("Body");
    expect(splitSkillFrontmatter(copy)).toEqual({ frontmatter: copy, body: "" });
  });
});
