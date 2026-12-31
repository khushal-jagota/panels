import type { FoundSkill, PersonalSkills, SavedSkill, SavedSkillSummary } from "../../../server/skills/personal_contracts";
import { fetchJson } from "./api";
import { mutateJson } from "./mutate";
import { errorMessage } from "./ui";

export function readSkills(machineId: string | null = null) {
  return fetchJson<PersonalSkills>("/api/personal-skills" + (machineId ? `?machine_id=${encodeURIComponent(machineId)}` : ""));
}

export function readSavedSkill(item: SavedSkillSummary) {
  return fetchJson<SavedSkill>(`/api/personal-skills/saved/${encodeURIComponent(item.name)}?revision=${encodeURIComponent(item.revision)}`);
}

export function source(skill: FoundSkill) {
  return [...skill.agents, skill.computer].join(", ");
}

/** A name gets one row. The same text from two computers needs only one decision. */
export function skillChoices({ mine, found }: PersonalSkills): SkillChoice[] {
  const groups = new Map<string, FoundSkill[]>();
  for (const skill of found) {
    const versions = groups.get(skill.name) ?? [];
    if (!versions.some(item => item.revision === skill.revision)) versions.push(skill);
    groups.set(skill.name, versions);
  }
  return [...groups].flatMap(([name, versions]) => {
    const saved = mine.find(item => item.name === name);
    const others = versions.filter(item => item.revision !== saved?.revision);
    return others.length ? [new SkillChoice(name, others, saved)] : [];
  });
}

function address({ machine_id, id, revision }: FoundSkill) {
  return { machine_id, id, revision };
}

export class SkillChoice {
  shown: FoundSkill | SavedSkillSummary;
  text = $state<string | undefined>();
  problem = $state<string | null>(null);
  picked = $state(false);
  reading = $state(false);
  copying = $state(false);
  copied = $state(false);

  constructor(readonly name: string, readonly versions: FoundSkill[], readonly saved?: SavedSkillSummary) {
    this.shown = $state.raw(versions[0]!);
  }

  get simple() { return this.versions.length === 1 && !this.saved && !this.versions[0]!.error; }
  get ready() { return this.text !== undefined && "id" in this.shown && !this.copying && !this.copied; }

  async show(item = this.shown) {
    if (item !== this.shown) {
      this.shown = item;
      this.picked = false;
      this.text = undefined;
      this.reading = false;
    }
    if (this.reading || this.text !== undefined) return;
    this.problem = null;
    if ("id" in item && item.error) { this.problem = item.error; return; }
    this.reading = true;
    try {
      const result = "id" in item ? await fetchJson<{ text: string }>("/api/personal-skills/preview", { method: "POST", body: address(item) }) : await readSavedSkill(item);
      if (item === this.shown) this.text = result.text;
    } catch (cause) {
      if (item === this.shown) this.problem = errorMessage(cause);
    } finally {
      if (item === this.shown) this.reading = false;
    }
  }

  pick(on: boolean) {
    this.picked = on;
    if (on) void this.show();
  }

  async copy() {
    if (!this.ready || !("id" in this.shown)) return;
    this.copying = true;
    this.problem = null;
    try {
      const saved = await mutateJson<SavedSkill>("/api/personal-skills/copy", {
        method: "POST", body: { ...address(this.shown), replace_revision: this.saved?.revision }
      });
      this.copied = true;
      return saved;
    } catch (cause) {
      this.problem = errorMessage(cause);
    } finally {
      this.copying = false;
    }
  }
}
