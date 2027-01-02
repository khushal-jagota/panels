# The setup of a new home

A new home opens in its setup, on the web and in the Mac app. The iPhone app, the `staff` command and the API work as usual meanwhile. The steps stand in [the setup office](setup-office.md).

## New and finished

The installer creates the database and writes `unfinished_setup.json` beside it (`server/installation/create_home_database.ts`). The file names the step at which a person continues, on any device. A home without the file has no setup, so an update never opens one. The command that restores a backup removes the file, because that home is not new. An update that goes back keeps it. The demo and the smoke test build their database in another way, and have no setup.

`POST /api/home-setup/finish` ends the setup. The last Continue sends it, with the first task as `first_task`. The release checks send it with the body `{}` (`server/environments/release/testing/finish_home_setup.ts`). The browser tests remove the file before their server starts. The request asks for no agent. A release from before the setup answers 404. The file then stays until The Boss has a conversation, because it holds [the first task](#the-first-task).

A new home has no Worker types and none of their skills. Ready Managers bring them. A home that exists keeps its types. The demo, the browser tests and the other test homes add the shipped types with `seed_shipped_worker_types`.

## The steps

Hello, agents, model, look, Hire Managers, GitHub, skills and first task. Each Continue saves its choice in its real place, and then the next step with `PUT /api/home-setup/step`. On a finished home this request and `PUT /api/home-setup/agent` change nothing.

- **Hello** is the first page of the Mac app, before the home exists (`DesktopSetup.svelte`). A browser that opens a new home gets it from the home.
- **Model** saves the program, account and model together for The Boss and new Managers. With one account the button shows the program. With several accounts each button includes its name and opens its own models. The first task waits for the saved account. Each Worker type whose own agent is not ready gets them too. A default is saved as an empty model, which is the agent's own choice.
- **Look** saves to the same place as the avatar editor.
- **Hire Managers** shows the ready Managers that ship with Regular Staff, with the card of the Managers to hire page. Continue hires the selected Managers with `POST /api/home-setup/packages`. Their Worker types follow the rule of the model step.
- **GitHub** shows only when the home has the Coding Manager. It [connects GitHub](github.md) and asks for no repositories. Then the setup goes on by itself. A machine without Git does not stop this step. A card says how to install Git, and the page looks for it every five seconds until it is there. A Mac can install it with Apple's tools: `POST /api/github/git/install` opens Apple's own window on that Mac. On Ubuntu and Debian the machine names the command (`server/core/install_command.ts`). Another system, or a machine with older code, gets no command.
- **Bring your skills** appears only if a computer has skills to offer. It follows Hire Managers when GitHub is absent. A computer that joins an existing home gets this step after its agents. Nothing starts selected. Back keeps the choices. “Start without them” goes straight on. [Skills](skills.md) covers the preview and copy.
- **First task** can be empty.

An agent that installs or waits for its sign-in is enough to go on. A line next to Back shows it, also when its install failed. In the app, a failed install shows as a problem card in the sidebar (`web/src/lib/homeSetup/agentWatch.svelte.ts`).

After the agents of a server, the page calls `offerThisMac()` of the Mac app, which can ask "Should agents work on this Mac too?" (`desktop/src/bridge.ts`). The app then opens the home at one of two addresses:

| Address | What shows |
| --- | --- |
| `#/setup/agents?machine=<machine_id>` | The agents of that machine. Then the model, or the app if the home finished its setup. |
| `#/setup/model` | The model, or the app if the home finished its setup. |

## Choose your agents

The page lists the agents of the home machine. It installs them and signs in with the same sheet as Settings → Backends. For Codex and Claude the sheet shows the bytes on the disk and the size that the vendor published. A number that stands still or passes the total does not show (`server/conversation/snapshot/install_progress.ts`). The page uses the home’s selection decision. For the saved card, an agent is ready when it is installed, does not need a sign-in and lists a model (`server/home_setup/ready_agent.ts`). Ready says that the agent can answer, not which account is signed in. A ready agent whose model read ended with a part missing (`model_read`) shows the warning of the model picker under its name. It does not stop Continue. A read that still runs shows no warning.

The Boss uses the agent's own default model, or its first model when that default is not on its list.

Ready agents stand at the top. Then come the agents whose driver has `first_in_setup` in its client description, Codex and Claude. The others are behind one line with their number, and those that a person installs are last there. An agent that installs, whose install failed, or that the person started here and that still needs a sign-in, stays above the line.

A driver names its account in `account_name`. An agent that Regular Staff cannot install says how a person does it in `installed_by_person`.

## The first task

The home keeps the task in the file and sends it to The Boss as a message of the person (`server/home_setup/first_task.ts`). It waits while the agent of The Boss is not ready. It does not wait for code, because the home cannot tell from the text if a task needs it. Each change of the home makes it look again. The home never changes the agent that the person chose.

The wait holds only while The Boss has no conversation. If the person writes to him first, the task goes out right after that message.

The task is sent once. It has its message ID before the send, and the message record holds each message before an agent gets it. A home that stops between the send and the end of the file finds the ID in the record, and does not send again. A start that failed goes again with a new ID, after 30 seconds at the earliest. The third failed start is the last one, and its refused message stays in the conversation. A Stop ends the task.

Until The Boss has a conversation, his page says what the task waits for. "Choose your agents" opens that step again over the app. Without a task, he asks for one. If the Coding Manager then has no project with code, and GitHub is not connected, he offers "Connect GitHub".

## Known limits

- In a browser, the empty app can show for a moment before the setup.
- A signed-out Muse Code can list saved models, and then it looks ready.
- A home that moves to another machine in the middle of its setup loses the file, so its setup ends.
- A held first task is lost when the home moves to another machine or comes from a backup.
- After a new load of the page, the app forgets which install it watched. The line next to Back and the card in the sidebar then go away.
