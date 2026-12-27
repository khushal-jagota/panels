# Previews

A preview lets the owner open a running application from a Ticket. The application runs on the Ticket's machine, and the link stays on the tailnet. A document or a saved HTML artifact uses the Ticket's file preview instead.

## What it is made of

- A registry. It holds one preview for each Ticket, at `/dev/tickets/<ticket-id>/<generation>/`.
- A proxy. The server relays HTTP and WebSocket traffic to the Ticket's machine. Machine code forwards it to the app on loopback.
- The `panels preview` commands. The steps are in [the preview runbook](../ops/runbooks/application-preview.md).

If the channel between the machine and the home is cut, the machine connects the same preview again at the same address. Until then the address answers 503. Both ends stop after 120 seconds. The machine stops earlier when the app is gone. A preview that was stopped, or whose Ticket ended or moved, stays ended.

The proxy does not rewrite pages or strip the prefix, so the app must serve under that exact base path. Previews need trusted Tailscale ingress on the live host.

## Trust

Preview pages run in Regular Staff's own browser origin. Their scripts can call its APIs and read its storage. The app also runs under the same account as machine code. The registration check shows where a process runs from. It does not show who wrote it, and it does not contain it. Never put a vendor demo, a downloaded sample or a page with third-party scripts behind a preview.

Only tailnet members can reach the origin. This is not local authentication: any process on the host can reach a loopback port.

## Code

- `server/previews/`: the registry, the proxy, the process checks on Linux and the Mac, and the machine side (`machine.ts`). Limits are in `config.ts` and `limits.ts`.
- `server/tests/preview_soak.ts`: a manual soak on private homes, outside the test suite. Its header gives the usage.
