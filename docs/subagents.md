# Sub-agents that Regular Staff starts

An agent can give a part of its work to a sub-agent of any program and model that its computer has. The sub-agents of the programs stay as they are, and an agent can use both.

A Worker, a Manager or The Boss runs `staff subagent start` with a program, a title and a task. With several accounts, it must name one with `--account`. With one, the command sends that account. The server refuses an order without an account or with an account of another program. The model and reasoning effort are optional. The command answers at once. The report comes later as a message and wakes the agent.

## What it is

- **Its own conversation, process and identity**, as [an agent that reviews](tickets.md#an-agent-as-reviewer) has. Its scratch folder and its tmux belong to it alone. Its row in `agents` names the conversation of the agent that asked.
- **The folder of the agent that asked**, on the same computer. Two agents can write over each other, so the agent gives each one its own files.
- **Only its task.** It does not see the earlier chat. The last message of its turn is the report.
- **Its memory stays.** `staff subagent message` reaches it during its work. After a report the same command lets it go on. A program that takes no message during a turn gets it after the turn.
- **A background task in the chat of the agent that asked.** So the web and the iPhone show it as they show every sub-agent, with its model before the title.

An agent can have three at work at the same time. `staff subagent list` shows those and the last ten that started, and it says how many older ones it leaves out.

## What it can do

It never has more rights than the agent that asked, and it cannot act as that agent or as the User.

- It uses [Connections](connections.md) with the same permissions.
- It writes to nobody, files no proposal, and starts no sub-agent of Regular Staff. [The rule for every guarded call](authority.md) refuses that.
- If the agent asks first, the sub-agent asks first. The same program works in the same [mode](conversations.md#the-modes-of-an-agent-program). The modes of two programs do not compare, so another program gets its first mode that asks. A program without such a mode does not start.
- The access of now counts, also during the work. If the User changes it, a program that cannot take the change stops, and the agent that asked hears of it.

A question of its program becomes a card in the chat of the agent that asked. The card names the sub-agent. It shows if the answer waits in the queue of the sub-agent, arrived or was refused. Nobody answers a question about what to do: Regular Staff tells the sub-agent to decide and to name its choice.

## How it ends

It ends its work with a report. A failure or a loss in a restart also reaches the agent that asked. The report holds the tokens that the program counted, if it counts them.

The answer to a card can come after the report. Then the sub-agent works again, its row comes back, and it reports again.

`staff subagent stop` ends one, and its open cards end with it. A stop, a reset or a restart of the agent that asked ends all of them, and so does backlog. When the Ticket is done or deleted, or the Manager is deleted, they also lose their identity. Their conversations stay as a record.

## Its cost for the home

A Manager keeps its old sub-agents, so there can be hundreds. After a change in the home, Regular Staff looks only at those with a live row or a running turn, and at those whose agent is gone. The others are at rest. A late answer to a card starts a turn, so the sub-agent is looked at again.

## Code

- `server/subagents/`: the start, the messages, the report, the questions and the end. `access.ts` holds the limit of the rights.
- `server/agent_identity/subagents.ts`: the identity.
- `server/executor/machine/runner/localization.ts`: the folder and the role text on the computer.
