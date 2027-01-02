# Who may act

**An actor may do anything the owner can do to something under that actor.**

The owner, Chief, Managers, and Workers all call the same routes. There is no separate interface for agents. Who the caller is, and where the target sits, decides whether the call is admitted.

## Who can call

The server knows four kinds of caller: the **owner**, **Chief**, a **Manager**, and a **Ticket** (its Worker). A call that is none of these is unidentified. An agent's `staff` calls carry its identity, set by the conversation that launched it.

Each agent conversation receives a private launch credential. The CLI sends it automatically. The server checks its hash and resolves the caller from the conversation’s current Ticket, Chief or Manager association. Role names, ids and the `X-Regular-Staff-Actor` header grant no authority. The home reads each `X-Plan-*` header of an earlier version as that header. A missing, invalid or revoked agent credential never makes an agent the owner.

Agents use `staff api` when no dedicated command covers a route. This keeps the credential inside the same automatic transport as ordinary commands. Deployment recovery prompts give agents that command rather than an unauthenticated HTTP instruction. Recap requests name `staff recap`, which writes the caller's own recap.

For access from another device, the owner signs in to Tailscale. The installed home trusts its configured Tailscale login. Tailscale Serve adds the login header. It adds none for a tagged device or a Funnel visitor, so the home refuses each request that Serve passed on without a login, also for a read or with a credential. A program on the home's own machine does not come through Serve, so it needs no login. This owner path is separate from agent credentials. The owner uses the web app, the desktop app and the iOS app. A request through that login that names itself as the Regular Staff CLI, with no agent credential, is not the owner. It is an external sender, with the rights of an unidentified caller. The CLI header can only withhold owner authority, never grant it.

Panels answers only to its own names. `localhost`, any IP address and the configured Tailscale address need no setup. To reach a home without Tailscale by your own name through a proxy, set `home_name` in its `config.yaml` to that name, without `https://`, and restart the home. It holds one name. Any other name is refused, also for a read, and the refusal names the setting. The public demo holds fictional work and answers to any name.

A shared home can take a new Tailscale name of its own machine, and this one write needs no owner. The machine was renamed, so no owner can reach the home. The home does not believe the caller. It reads Tailscale itself, and takes only its own current name, only while Tailscale has the login that it already trusts. The call must come from the same machine. Tailscale Serve marks each request that it forwards, so another device is refused, and so is any page. The login never changes this way. An address with a port stays as it is. Any program on the machine can ask, and gets no more than the true name and one restart. If you reach the home through the name of another device, such a call replaces that address with the plain name of this machine. The home cannot tell that case from a new device that took its old name.

On every home, a write or a live connection from a web page must come from the server's own address. With Tailscale, that is the configured address. Without it, the page's address must match the `Host` of the request, so a proxy in front of the home must pass the original `Host`. A page with no address of its own (`Origin: null`) is refused. A request with no `Origin` is normally not a web page, so it passes. But if the browser marks a write or a live connection as sent from another address (`Sec-Fetch-Site`), it is refused, except from the desktop app. The desktop app is the one other origin that the server accepts. Its address is `regularstaff://app`, or `panels://app` in an earlier app. `server/shared/appAddress.ts` names both. The server sends CORS headers to these origins only, for reads, writes, preflights and live streams. The origin adds no identity: the app still reaches a hosted server through Tailscale Serve. The app as built forwards its requests from its native side, which sends no Origin, so it does not rely on this rule.

Client version headers describe software and devices. They grant no authority and do not replace launch credentials or trusted ingress.

Settings has a Devices list: the home, then each iPhone, Mac app and browser that has reached it, with its name, kind and last use. Each app's page shows when it was added and last used, and holds Remove. Agent machines and the command line are not on it. Machines have [their own Remove](executor.md#removing-a-machine). The owner can remove any app but the one in hand. The server then refuses every request and live socket from that installation with "device removed", and no longer records it. The app erases its saved data and returns to first launch. It acts only on a refusal from its own saved home, never on one from another address or after a redirect. When the owner connects an iPhone to a home that removed it before, the iPhone takes a new installation id there and erases nothing. Remove is a remote erase, not a lock: the installation id is the app's own claim, so whoever holds a device on the owner's Tailscale can add Panels to it again.

An unidentified caller, shown as "External sender", stands above nothing. It can read what any caller can read and send a message to Chief. Other writes are refused. The refusal directs an agent to the authenticated CLI API command instead of hand-built headers. Regular Staff supplies a resumed child with its credential. A terminal without identity and the stall watchdog use unidentified access on the live host.

A server without trusted ingress, such as staging or a local checkout, normally grants owner access to a call with no identity. An attempted agent call with an invalid credential or old identity headers stays unidentified there too.

This catches accidents, not deliberate impersonation by a process running as the same Unix user. Such a process could read another process’s launch credential or fake the Tailscale header at the loopback listener. Separate Unix users remain outside this boundary.

## Who did it

`services.identity(request)` also says who is the author, for the record of [changes](things.md). This gives no rights.

- `who` is a person, an agent with its conversation, or "not known". A request from a screen has the first person, whose id is `owner`, until several people can sign in. On a home with no sign-in, a command has the rights of the owner, but its author is not known.
- `for_whom` is the person whose message the agent works on. It is empty if no person wrote to the agent in this turn, for example if a Manager gave it the work. It is also empty for a script on a timer.

A live connection gives the same answer as `who` in each subscription. No code compares the id of a person with `owner` or reads a right from it.

## What sits under whom

```text
Owner and Chief    Everything, including Regular Staff itself
Manager            Its work and its current Tickets
Ticket             Work belonging to the Ticket
```

A Ticket sits under its supervisor. Its Worker can file a proposal and cannot approve it. The [Reviewer](tickets.md#reviewers-and-assignment) receives the review. The User, The Boss and the assigned Manager can decide the proposal, even when it needs User review.

An [agent Reviewer](tickets.md#an-agent-as-reviewer) stands above nothing. It can approve, send back or move the one proposal that waits for it, and read what a Worker of the Ticket can read. Its right ends with the review.

A [sub-agent](subagents.md) also stands above nothing. It reads what the agent that asked can read, and it writes to nobody.

A Worker can submit a [new Ticket at Brief](tickets.md#how-a-stage-advances) to the Chief or its own Manager. Creation gives the Worker no authority over the new Ticket. Other creators need authority over the selected supervisor’s work.

A handoff acts on the Ticket under its current supervisor. Its Manager can hand it away and immediately loses control. The new Manager gains control. A machine move changes where the work runs and leaves that relationship intact.

## What an action affects

- **Agent controls** follow the Ticket, Manager or Chief being controlled. The same applies to their conversations, pending questions, attachments and requests. Each agent can read a conversation, but only its own agent and those above it can open the kept copy of a page in it, because the copy can hold private files. A queued move checks the current assignment when it runs.
- **Personal acts** keep their author. A Worker files its own proposals and writes its recap. It can also rerun the command of its own Ticket at a [command stage](worker-steps.md#command-stages), but it cannot restart itself. A Manager maintains its recap, page and artifacts. Any identified agent can message another agent directly. A message grants no control over either party. Only the uploader can attach a file, and only to its original destination.
- **A Worker type** can be saved by a Manager, after the User's yes in chat. Only the owner and Chief can answer a message from the [proposal of a stage](worker-types.md#changing-a-type), which is itself the yes to that change. Only the owner and Chief can delete one.
- **[Schedules](managers.md#schedules)** belong to the Manager or The Boss that set them. Only that principal can read the definition, change it or stop it. The User and The Boss can view summaries for active Managers and The Boss, change the time, and pause or resume. A scheduled Ticket needs the same authority at creation as a direct request.
- **[Scripts that watch services](watches.md)** belong to the agent that saved them. Only that agent can read the text or change it. The User and The Boss see them, can turn them on or off, and can delete one. Only they can turn on a script that the User turned off. If The Boss turned it off, its agent can turn it on.
- **[Measure sources](measures.md)** and their outputs follow the saved source owner. A Worker can build a source under its Ticket. After a Manager takes it over the Worker loses access. A Manager also owns the manual measures it creates.
- **Regular Staff itself** includes shared settings, machines, updates, Projects, skills, the removal of Worker types, connections and saved keys, preview publication, shared measures, and the owner’s inbox and devices. Only the owner and Chief control these. [Dangerous mode](conversations.md#dangerous-mode) and [the modes of an agent program](conversations.md#the-modes-of-an-agent-program) are stricter: only the owner can change them. Each answer to an Allow question or to an approval card also belongs to the owner alone. [Connecting Slack or Telegram to The Boss](boss-chat.md) does too: only the owner can read the state, which holds the one-time code, connect or disconnect. The linked person answers cards as the owner. The owner and Chief can [install an agent](conversations.md#install-an-agent). One limit: a script in an artifact runs with the owner's session. So it can start the install of an agent that Regular Staff knows, just as it can already press Update. It cannot name another program, address or version. In the same way it could connect a Slack app or a Telegram bot of its own to The Boss. Before changing a [skill](skills.md), the Chief must obtain the owner’s explicit approval for the exact text.

## The Boss has the rights of the User

`server/core/authority/user_rights.ts` holds the one check. A route that a Manager and a Worker cannot use calls it, and it lets the User and The Boss in. The routes of Dangerous mode, of the modes of the agent programs and of the answers to approvals do not use it. They take the User alone. So do the routes of the memory that choose [what goes in and what counts](memory.md#what-the-boss-can-do).

The record says who did it. Each successful change of The Boss goes into `chief_changes` with its time, method and path, unless the thing keeps its own author. The row holds no query and no body, because both can hold a key. `staff chief changes` prints the list. A pause of The Boss does not lock out the Manager. A pause of the User does.

## Reads and requests

General Ticket and Manager lists stay open. Manager workspaces, page readings and move progress follow the same ownership as their underlying records, including when a screen reads a saved resource.

A Worker can also read the files in the `artifacts/` folder of its current Manager. A move to another Manager ends that access. The rest of the Manager's home stays closed, also through a link inside `artifacts/`, and the Worker can write nothing there. Ticket files are open to every caller.

[Work activity](measures.md) requires the owner through trusted ingress, the authenticated Chief, or the dedicated bearer credential `Panels_work_activity_read`. Even a local request needs authentication. A source that can resolve that name in the [saved keys](connections.md#saved-keys) can read the counts. A tagged device cannot, because the home refuses it first. The credential grants no other access.

The owner and Chief can request any agent’s recap. A Manager can request one from its current Workers. Each request names the caller and clears the old recap before delivery.

## Code

- `server/core/authority/logic.ts`: the rule and the targets of operations.
- `server/core/authority/intake.ts`: checks requests and machine commands against the target and relation at intake.
- `server/core/authority/service.ts`: supplies the database facts for the rank rule.
- `server/core/authority/identity.ts`: turns a request into a caller. Executor self-reads enter through a verified in-process context.
- `server/core/authority/person.ts`: the person at a screen.
- `server/agent_identity/`: conversation credentials, hash storage and private launch delivery.

_Last verified: 2026-12-22._
