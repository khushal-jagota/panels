import { mutateJsonAndWaitForScreen } from "./mutate";
import type { ManagedSkill, ManagedSkillField, ManagedSkillPatch } from "./types";

export async function saveSkillField(
  skillName: string,
  field: ManagedSkillField,
  raw: string,
  original: string
): Promise<void> {
  const body: ManagedSkillPatch & { edited_from: ManagedSkillPatch } = { [field]: raw, edited_from: { [field]: original } };
  await mutateJsonAndWaitForScreen<ManagedSkill>(`/api/skills/${encodeURIComponent(skillName)}`, {
    method: "PATCH",
    body
  });
}
