import { saveFields } from "./settings/saveEdit";
import type { ManagedSkillField, ManagedSkillPatch } from "./types";

export function saveSkillField(
  skillName: string,
  field: ManagedSkillField,
  raw: string,
  original: string
): Promise<void> {
  return saveFields<ManagedSkillPatch>(`/api/skills/${encodeURIComponent(skillName)}`, { [field]: raw }, { [field]: original });
}
