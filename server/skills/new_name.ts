/** The rule for the name of a new skill. A saved skill can have an older name that breaks it. */
export function is_new_skill_name(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*$/.test(name);
}
