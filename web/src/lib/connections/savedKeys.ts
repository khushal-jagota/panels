import type { CredentialMetadata, CredentialValue } from "../../../../server/connections/keys/contracts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

const ROOT = "/api/credentials";
const PAGE = 100;

export type SavedKey = CredentialMetadata & { values: CredentialValue[] };
type SavedKeyPage = { credentials: SavedKey[]; page: { next_offset: number | null } };

export async function readSavedKeys(): Promise<SavedKey[]> {
  const keys: SavedKey[] = [];
  for (;;) {
    const { credentials, page } = await fetchJson<SavedKeyPage>(`${ROOT}?limit=${PAGE}&offset=${keys.length}`);
    keys.push(...credentials);
    if (page.next_offset === null) return keys.sort((a, b) => a.reference.name.localeCompare(b.reference.name));
  }
}

/** A key with one value answers `request`, and scripts ask for two or more values by their names. */
export function addSavedKey(name: string, values: ReadonlyArray<{ name: string; value: string }>): Promise<unknown> {
  const type = values.length === 1
    ? { auth_kind: "bearer", secret: { token: values[0]!.value } }
    : { auth_kind: "fields", secret: { fields: Object.fromEntries(values.map(value => [value.name, value.value])) } };
  return mutateJson(ROOT, { method: "POST", body: { scheme: "local", name, ...type } });
}
export const replaceSavedValue = (key: SavedKey, name: string, value: string): Promise<unknown> =>
  mutateJson(`${ROOT}/${key.id}/values/${encodeURIComponent(name)}`, { method: "PUT", body: { expected_revision: key.revision, value } });
export const removeSavedKey = (key: SavedKey): Promise<unknown> => mutateJson(`${ROOT}/${key.id}`, { method: "DELETE" });

/** Scripts use this name in code, so it takes the form that the home accepts. */
export const valueName = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 64);
/** The home names the one value of a simple key itself. */
export const valueLabel = (key: SavedKey, name: string): string => key.auth_kind === "bearer" || key.auth_kind === "header" ? "Value" : name;
