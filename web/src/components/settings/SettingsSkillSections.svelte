<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import Button from "../Button.svelte";
  import SettingsMarkdownWell from "./SettingsMarkdownWell.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { closeEdit, hasChangedText, skillEditsOf, type SkillEdit } from "../../lib/settings/skillEdits.svelte";
  import { splitSkillFrontmatter } from "../../lib/settings/skillFrontmatter";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import type { ManagedSkill, ManagedSkillField } from "../../lib/types";

  /* An agent's skill: its name, its description, and its instructions. Description and
     instructions each open an editor with Save and Cancel. A failed save keeps the editor
     open with the text and says why. The instructions are edited without the copies of
     frontmatter some stored bodies begin with; those are written back as they were. */
  let { skill, first = false, rowIdPrefix, descriptionAriaLabel, bodyAriaLabel, bodyPlaceholder, onSave }: {
    skill: ManagedSkill;
    first?: boolean;
    /** `agents:<id>`; the description row is `<prefix>:description`. */
    rowIdPrefix: string;
    descriptionAriaLabel: string;
    bodyAriaLabel: string;
    bodyPlaceholder: string;
    onSave: (field: ManagedSkillField, raw: string, original: string) => Promise<void>;
  } = $props();

  const { description, body } = skillEditsOf(untrack(() => skill.name));
  onDestroy(() => { for (const edit of [description, body]) if (!hasChangedText(edit)) closeEdit(edit); });

  /** Only a press on Edit takes the focus, not text that was kept from before. */
  let pressed: SkillEdit | null = null;
  function open(editor: SkillEdit, stored: string, text = stored): void {
    pressed = editor;
    editor.opened = text;
    editor.original = stored;
    editor.draft = text;
    editor.error = null;
  }

  async function save(editor: SkillEdit, field: ManagedSkillField, frontmatter = ""): Promise<void> {
    if (editor.draft === null || editor.saving) return;
    const next = frontmatter + editor.draft;
    if (next === editor.original) { closeEdit(editor); return; }
    editor.saving = true;
    editor.error = null;
    try {
      await onSave(field, next, editor.original);
      editor.draft = null;
    } catch (error) {
      editor.error = error;
    } finally {
      editor.saving = false;
    }
  }

  function saveDescription(): Promise<void> {
    return save(description, "description");
  }

  function saveBody(): Promise<void> {
    return save(body, "markdown_body", splitSkillFrontmatter(body.original).frontmatter);
  }

  function keys(event: KeyboardEvent, editor: SkillEdit, commit: () => Promise<void>): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape" && !hasChangedText(editor)) {
      event.preventDefault();
      closeEdit(editor);
    }
  }

  function focus(node: HTMLTextAreaElement, editor: SkillEdit): void {
    if (pressed === editor) node.focus();
  }
</script>

{#snippet form(editor: SkillEdit, commit: () => Promise<void>, label: string, mono: boolean, placeholder: string)}
  <div class="settings-form">
    <textarea class="settings-input" class:settings-input--code={mono} rows={mono ? undefined : 3}
      aria-label={label} {placeholder} disabled={editor.saving} value={editor.draft ?? ""}
      oninput={(event) => (editor.draft = event.currentTarget.value)}
      onkeydown={(event) => keys(event, editor, commit)} use:focus={editor}></textarea>
    <div class="settings-actions">
      <Button variant="primary" disabled={editor.saving} onclick={() => void commit()}>{editor.saving ? "Saving…" : "Save"}</Button>
      <Button variant="ghost" disabled={editor.saving} onclick={() => closeEdit(editor)}>Cancel</Button>
    </div>
    {#if editor.error}<div class="settings-skill-error" role="alert">{saveFailureText(editor.error, "Could not save. Regular Staff did not change the skill.", "form")}</div>{/if}
  </div>
{/snippet}

<SettingsSection title="Skill" {first}>
  <SettingsRow label="Name" value={{ text: skill.name }} rowId={`${rowIdPrefix}:name`} />
  {#if description.draft === null}
    <SettingsRow label="Description" description={skill.description} rowId={`${rowIdPrefix}:description`}>
      {#snippet control()}<Button variant="ghost" onclick={() => open(description, skill.description)}>Edit</Button>{/snippet}
    </SettingsRow>
  {:else}
    <SettingsRow label="Description" rowId={`${rowIdPrefix}:description`}>
      {#snippet after()}{@render form(description, saveDescription, descriptionAriaLabel, false, "")}{/snippet}
    </SettingsRow>
  {/if}
</SettingsSection>

<SettingsSection title="Instructions" rows={false}>
  {#snippet action()}
    {#if body.draft === null}<Button variant="ghost" onclick={() => open(body, skill.markdown_body, splitSkillFrontmatter(skill.markdown_body).body)}>Edit</Button>{/if}
  {/snippet}
  {#if body.draft === null}
    <SettingsMarkdownWell markdown={skill.markdown_body} />
  {:else}
    {@render form(body, saveBody, bodyAriaLabel, true, bodyPlaceholder)}
  {/if}
</SettingsSection>

<style>
  .settings-skill-error { font-size:var(--type-small); line-height:1.45; color:var(--accent-error); }
</style>
