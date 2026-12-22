<script module lang="ts">
  export type GitHubMachine = { machineId: string; name: string; available: boolean; ghInstalled: boolean };
</script>

<script lang="ts">
  /* Connects GitHub on each ticked machine in turn, in the one sign-in sheet. A machine that is
   * connected already is done at once, with no code. */
  import BackendSignInSheet from "../settings/BackendSignInSheet.svelte";
  import type { BackendSnapshot } from "../../lib/conversation/wire";
  import { GITHUB_KEY, githubSheetPorts } from "../../lib/github/github";

  let { onChanged }: {
    /** A machine's sign-in changed, so what the page shows of it is out of date. */
    onChanged: (machineId: string) => Promise<void>;
  } = $props();
  let sheet: BackendSignInSheet;
  const ports = githubSheetPorts(machineId => onChanged(machineId));

  /** One machine that the person named already, so the code shows at once. */
  export function connect(machine: GitHubMachine): void {
    open([machine]);
    sheet.start();
  }
  export function open(machines: readonly GitHubMachine[], tick?: ReadonlySet<string>): void {
    sheet.open({ key: GITHUB_KEY, label: "GitHub" }, "sign_in", machines.map(({ machineId, name, available, ghInstalled }) => ({
      machineId, name, available,
      // The sheet reads only these two facts of an agent's card.
      snapshot: { backend_key: GITHUB_KEY, installed: ghInstalled } as BackendSnapshot
    })), tick);
  }
</script>

<BackendSignInSheet bind:this={sheet} {ports} />
