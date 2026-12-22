# Releases

This folder builds, checks, publishes and unpacks sealed releases. `publication_main.ts` builds the Linux server package, `mac_home_main.ts` builds the Mac home and `github_publication_main.ts` publishes. `admission.ts` checks a release, `units.ts` quotes one systemd value and `migrations.ts` checks database revisions. See [Deployment](../../../docs/deployment.md).

**Danger:** the build proof (`prove_built_runtime`) runs code from the candidate with the rights of the host user. It is not a sandbox. It does not sweep descendants of a tool that exits normally.
