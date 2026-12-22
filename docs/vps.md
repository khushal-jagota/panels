# Diagnostics

Diagnostics shows the health of the machine that runs Regular Staff: CPU, memory, load, disk, network, services and processes, with short trends. It does not deploy, back up or alert. It is in Settings, Diagnostics (`#/settings/diagnostics`).

A sampler in the server writes readings to a SQLite file beside the application database. These writes do not make open screens reload.

The same store keeps connection records, described in [live updates](live-updates.md). `panels connection records` lists them by time and device. Any agent on the server can run `panels connection records --failures` for one timeline of failures across machines and desktop apps.

On Linux, each sample also records how the machine reaches every tailnet device, from `tailscale status --json` and `tailscale debug metrics`. The page does not show this yet.

Temperature and fan readings are unavailable on this guest. The Mac collector has no service grouping, so an empty service table there does not show that launchd has no jobs.

## Code

- `server/environments/vps_metrics/`: sampler, collectors, store and retention. Limits are in `configuration.ts`.
- `web/src/components/vps/`: the page.
