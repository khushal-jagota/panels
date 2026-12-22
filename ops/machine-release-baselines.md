# Retained machine archives

Publication checks use retained machine archives to prove that an old machine can update and that the previous build can work with the candidate server.

On 25 November 2026, Khushal raised the supported floor, the “oldest” baseline, to the first permanent server Release:

`server-54aede8564ee693d178cae55d3acb04ca9d770f4-45315260518-1`

Machines below commit `54aede8564ee693d178cae55d3acb04ca9d770f4` no longer update directly. A new Release does not advance this floor automatically.

[`machine_baselines.json`](../server/environments/release/machine_baselines.json) records the decision and pins each floor archive. The “previous” baseline comes from the newest published, non-prerelease `server-*` Release. The loader is [`machine_baselines.ts`](../server/environments/release/machine_baselines.ts). A missing Release or a digest mismatch blocks the check.
