// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { describe, expect, it, vi } from "vitest";
import SettingsSkillSections from "../src/components/settings/SettingsSkillSections.svelte";
import { splitSkillFrontmatter } from "../src/lib/settings/skillFrontmatter";

// Live skill bodies begin with one or two copies of their frontmatter. Settings must render
// none of it, and a save that writes the split back must not change what was hidden.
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
    const onSave = vi.fn().mockRejectedValue(new Error("This skill changed since you opened it."));
    const page = mount(SettingsSkillSections, { target: document.body, props: {
      get skill() { return live.get("skill")!; },
      rowIdPrefix: "agents:manager", descriptionAriaLabel: "Description", bodyAriaLabel: "Body", bodyPlaceholder: "", onSave
    } });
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
    await expect.poll(() => document.body.textContent).toContain("changed since you opened it");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("markdown_body", `${frontmatter}# Typed\n`, stored);
    expect(document.querySelector("textarea")!.value).toBe("# Typed\n");
    await unmount(page);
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
