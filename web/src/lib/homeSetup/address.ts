/** The Mac app opens `#/setup/agents?machine=<machine_id>` after this Mac joined the home. */
export function joinedMachine(hash: string): string | null {
  const [path, query] = hash.split("?");
  return path === "#/setup/agents" ? new URLSearchParams(query).get("machine") : null;
}
