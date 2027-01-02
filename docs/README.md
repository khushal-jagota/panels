# Regular Staff

Regular Staff is the workspace where the owner directs agents, reviews what they propose and keeps the work that is committed. Each page here describes one system. [AGENTS.md](AGENTS.md) says how to edit them. Procedures are under [`ops/`](../ops/).

## Start here

- [The product](product.md): what Regular Staff is for.
- [Khushal's decisions](invariants.md): the only settled rules.

## The work

- [Ticket lifecycle](tickets.md): stages, proposals and Reviewers.
- [Worker types](worker-types.md): the workflows that ship.
- [Worker steps](worker-steps.md): how a ready Ticket gets its next prompt.
- [Skills](skills.md): the instructions that agents read.
- [Starting files](starting-files.md): the instructions that each new agent finds in its home.

## People, attention and screens

- [Managers and Chief](managers.md): shared direction and child Tickets.
- [Needs and the mover](needs.md): follow-ups and the loop that runs them.
- [Review](review.md): everything that waits on the owner.
- [What has changed](what-has-changed.md): the page that each release brings.
- [Sidebar cards](sidebar-cards.md): notices and setup steps in the web sidebar.
- [Measures](measures.md): dated numbers, their sources and datasets.
- [Historical attention](attention.md): where the owner was involved between two dates.
- [Projects](projects.md): the catalog that classifies work.
- [The setup office](setup-office.md): the picture and the frame of every setup step.
- [The setup of a new home](home-setup.md): how a home knows that it is new, and the step "Choose your agents".
- [Design](design.md): visual principles and the shared page kit.
- [Pages and lists](notebook.md): the tree of pages, labels, lists with their fields and views, and the calls for them.
- [Lists on the screen](lists-on-the-screen.md): how a value shows and how a person changes it.
- [The text of a page](page-text.md): what a page of the notebook can hold, and its Markdown.
- [Live screens](live-updates.md): why an open screen moves after a write.
- [Your month, wrapped](wrapped.md): the page that looks back at a month, and how it stays true.
- [Self-improving staff](memory.md): the memory that learns how the owner judges work.
- [Usage](usage.md): allowance, spend and backend setup.
- [Notifications](notifications.md): which events can reach a phone.
- [The desktop app](desktop.md): the Mac app.
- [Native iOS compatibility](ios-compatibility.md): how the server refuses unsupported app builds.
- [Things and their changes](things.md): the one way in for changes to events, pages and ties.
- [Choosing a date](dates.md): the small month, typed dates and the date settings of a person.
- [Who may act](authority.md): the rule behind every guarded call.

## Talking to an agent

- [Conversations](conversations.md): the path into an agent.
- [Talking with The Boss from Slack and Telegram](boss-chat.md): how messages and files get in, what goes out, the cards that the User answers there, the commands, and the known limits.
- [Sub-agents that Regular Staff starts](subagents.md): how an agent gives a part of its work to an agent of any program.
- [Connections](connections.md): accounts of outside services that every agent can use, and what each one allows.
- [Cloud computers](cloud-computers.md): the life of the computer that one Ticket or Manager has in the cloud.
- [Agent sign-ins of the home](agent-sign-ins.md): one sign-in for agents on machines that have none.
- [Cloud boxes](cloud-boxes.md): the small computers at Fly that a Ticket can run on, and what a seller of boxes must do.
- [Workers in the cloud of a maker](makers-clouds.md): Tickets that run in Claude's cloud or Codex Cloud, with no connection to the home.
- [Scripts that watch services](watches.md): how an agent looks at a service on a timer.
- [GitHub](github.md): the one GitHub sign-in, and how `git` and `gh` of agents use it.
- [Extra machines](executor.md): Workers on other Mac and Linux machines.
- [The command line](cli.md): how people and agents use `staff`.

## Operating a host

- [Environments](environments.md): live, staging, Ticket and local servers.
- [Deployment](deployment.md): from a push to `main` to an installed release.
- [Backups](backups.md): snapshots and restore.
- [Previews](previews.md): a tailnet link to a Ticket's running app.
- [Diagnostics](vps.md): health of the home machine.
- [Take in a new GBrain](../ops/runbooks/gbrain-update.md): how the memory gets a newer version.
- [Measuring speed](../ops/runbooks/measuring-speed.md): scripts that time reads, stalls and clicks.
