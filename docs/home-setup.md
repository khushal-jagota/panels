# The setup of a new home

A new home opens in its setup, on the web and in the Mac app. The iPhone app, the `panels` command and the API work as usual meanwhile. The steps stand in [the setup office](setup-office.md).

## New and finished

The installer creates the database and writes `unfinished_setup.json` beside it (`server/installation/database_main.ts`). The file names the step at which a person continues, on any device. A home without the file has no setup, so an update never opens one. The command that restores a backup removes the file, because that home is not new. An update that goes back keeps it. The demo and the smoke test build their database in another way, and have no setup.

`POST /api/home-setup/finish` with the body `{}` removes the file. The last Continue sends it, and so do the release checks (`server/environments/release/testing/finish_home_setup.ts`). The browser tests remove the file before their server starts. The request asks for no agent. A release from before the setup answers 404.

## The steps

Hello, agents, model and look. Each Continue saves its choice in its real place, and then the next step with `PUT /api/home-setup/step`. On a finished home this request and `PUT /api/home-setup/agent` change nothing.

- **Hello** is the first page of the Mac app, before the home exists (`DesktopSetup.svelte`). A browser that opens a new home gets it from the home.
- **Model** gives the agent and the model to The Boss and to new Managers. Each Worker type whose own agent is not ready gets them too. A default is saved as an empty model, which is the agent's own choice.
- **Look** saves to the same place as the avatar editor.

After the agents of a server, the page calls `offerThisMac()` of the Mac app, which can ask "Should agents work on this Mac too?" (`desktop/src/bridge.ts`). The app then opens the home at one of two addresses:

| Address | What shows |
| --- | --- |
| `#/setup/agents?machine=<machine_id>` | The agents of that machine. Then the model, or the app if the home finished its setup. |
| `#/setup/model` | The model, or the app if the home finished its setup. |

## Choose your agents

The page lists the agents of the home machine. It installs them and signs in with the same sheet as Settings → Backends. An agent is ready when it is installed, does not need a sign-in and lists a model (`server/home_setup/ready_agent.ts`). Ready says that the agent can answer, not which account is signed in. A ready agent whose model read ended with a part missing (`model_read`) shows the warning of the model picker under its name. It does not stop Continue. A read that still runs shows no warning.

The Boss uses the agent's own default model, or its first model when that default is not on its list.

A driver names its account in `account_name`. An agent that Regular Staff cannot install says how a person does it in `installed_by_person`.

## Known limits

- In a browser, the empty app can show for a moment before the setup.
- A signed-out Muse Code can list saved models, and then it looks ready.
- A home that moves to another machine in the middle of its setup loses the file, so its setup ends.
