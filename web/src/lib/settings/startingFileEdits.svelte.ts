import type { FileSet, StartingFile } from "../../../../server/starting_files/contracts";
import { mutateJsonAndWaitForScreen } from "../mutate";
import { saveFields } from "./saveEdit";

export type StartingFileFields = Omit<StartingFile, "file_set">;
export type StartingFileEdit = {
  /** The stored file that the edit began with. Null for a new file. */
  from: StartingFileFields | null;
  next: StartingFileFields;
  saving: boolean;
  error: unknown;
};

const NEW_FILE: StartingFileFields = { path: "", read_when: "", text: "" };
const open = $state<{ edits: Record<string, StartingFileEdit> }>({ edits: {} });
const key = (fileSet: FileSet, path: string | null) => JSON.stringify([fileSet, path]);

/** The open edit of one file, or of the new file if `path` is null. It stays when the person goes to another page. */
export function startingFileEdit(fileSet: FileSet, path: string | null): StartingFileEdit | undefined {
  return open.edits[key(fileSet, path)];
}

export function editStartingFile(fileSet: FileSet, file: StartingFileFields | null): void {
  const fields = ({ path, read_when, text }: StartingFileFields) => ({ path, read_when, text });
  open.edits[key(fileSet, file?.path ?? null)] = {
    from: file && fields(file), next: fields(file ?? NEW_FILE), saving: false, error: null
  };
}

export function hasChangedFields({ from, next }: StartingFileEdit): boolean {
  const before = from ?? NEW_FILE;
  return next.path !== before.path || next.read_when !== before.read_when || next.text !== before.text;
}

export function closeStartingFileEdit(fileSet: FileSet, path: string | null): void {
  if (!startingFileEdit(fileSet, path)?.saving) delete open.edits[key(fileSet, path)];
}

/** Forgets the edits of a set that hold no change. */
export function closeUnchangedEdits(fileSet: FileSet): void {
  for (const [name, edit] of Object.entries(open.edits)) {
    if (JSON.parse(name)[0] === fileSet && !hasChangedFields(edit)) closeStartingFileEdit(fileSet, edit.from?.path ?? null);
  }
}

const address = (fileSet: FileSet, path: string) =>
  `/api/starting-files/${[fileSet, ...path.split("/")].map(encodeURIComponent).join("/")}`;

export async function saveStartingFile(fileSet: FileSet, path: string | null): Promise<void> {
  const edit = startingFileEdit(fileSet, path);
  if (!edit || edit.saving) return;
  edit.saving = true;
  edit.error = null;
  try {
    if (edit.from) await saveFields(address(fileSet, edit.from.path), { ...edit.next }, { ...edit.from });
    else await mutateJsonAndWaitForScreen("/api/starting-files", { method: "POST", body: { file_set: fileSet, ...edit.next } });
    edit.saving = false;
    closeStartingFileEdit(fileSet, path);
  } catch (error) {
    edit.error = error;
    edit.saving = false;
  }
}

export async function deleteStartingFile(fileSet: FileSet, path: string): Promise<void> {
  await mutateJsonAndWaitForScreen(address(fileSet, path), { method: "DELETE" });
  closeStartingFileEdit(fileSet, path);
}
