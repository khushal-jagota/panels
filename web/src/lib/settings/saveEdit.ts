import { mutateJson, mutateJsonAndWaitForScreen } from "../mutate";
import { queryClient } from "../queryClient";

/* Every edit of a stored value in Settings goes out here. It names the value that the person
   started from, so the server refuses it when the stored value is a different one now. Send a
   repeat with the same `from`: the server accepts it if the first save worked. */
export function editBody(next: object, from: object): object {
  return { ...next, edited_from: from };
}

/** Saves one whole value, such as a model with its effort. */
export async function saveValue<T>(path: string, next: object, from: object, queryKey: readonly unknown[]): Promise<T> {
  const saved = await mutateJson<T>(path, { method: "PUT", body: editBody(next, from) });
  // An earlier refresh can still carry the previous value after this save.
  await queryClient.cancelQueries({ queryKey, exact: true });
  return saved;
}

/** Saves only the fields that the person changed, so an edit of another field by somebody else stays. */
export async function saveFields<T extends object>(path: string, next: T, from: T): Promise<void> {
  const changed = (Object.keys(next) as (keyof T)[]).filter((field) => next[field] !== from[field]);
  if (changed.length === 0) return;
  const pick = (record: T) => Object.fromEntries(changed.map((field) => [field, record[field]]));
  await mutateJsonAndWaitForScreen(path, { method: "PATCH", body: editBody(pick(next), pick(from)) });
}
