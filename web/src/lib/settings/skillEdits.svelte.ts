export type SkillEdit = {
  draft: string | null;
  /** The text that the editor opened with. */
  opened: string;
  /** The stored text that it came from. Save sends it, so the server refuses a save over a newer one. */
  original: string;
  saving: boolean;
  error: unknown;
};
export type SkillEdits = { readonly description: SkillEdit; readonly body: SkillEdit };

const edits = new Map<string, SkillEdits>();
const closed = (): SkillEdit => ({ draft: null, opened: "", original: "", saving: false, error: null });

/** The open edits of one skill. They stay when the person goes to another page. */
export function skillEditsOf(skill: string): SkillEdits {
  let found = edits.get(skill);
  if (!found) {
    const made = $state({ description: closed(), body: closed() });
    edits.set(skill, found = made);
  }
  return found;
}

export function hasChangedText(edit: SkillEdit): boolean {
  return edit.draft !== null && edit.draft !== edit.opened;
}

export function closeEdit(edit: SkillEdit): void {
  if (edit.saving) return;
  edit.draft = null;
  edit.error = null;
}
