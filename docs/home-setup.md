# The setup of a new home

A new home opens in its setup, on the web and in the Mac app. The iPhone app, the `panels` command and the API work as usual meanwhile. The steps stand in [the setup office](setup-office.md).

## New and finished

The installer creates the database and writes `unfinished_setup.json` beside it (`server/installation/database_main.ts`). The file names the step at which a person continues, on any device. A home without the file has no setup, so an update never opens one. The command that restores a backup removes the file, because that home is not new. An update that goes back keeps it. The demo and the smoke test build their database in another way, and have no setup.

`POST /api/home-setup/finish` with the body `{}` removes the file. The last Continue sends it, and so do the release checks (`server/environments/release/testing/finish_home_setup.ts`). The browser tests remove the file before their server starts. The request asks for no agent. A release from before the setup answers 404.

## Choose your agents

The page lists the agents of the home machine. It installs them and signs in with the same sheet as Settings → Backends. An agent is ready when it is installed, does not need a sign-in and lists a model (`server/home_setup/ready_agent.ts`). Ready says that the agent can answer, not which account is signed in. A ready agent whose model read ended with a part missing (`model_read`) shows the warning of the model picker under its name. It does not stop Continue. A read that still runs shows no warning.

Continue gives the first ready agent to The Boss and to new Managers. Each Worker type whose own agent is not ready gets it too. They use the agent's own default model, or its first model when that default is not on its list.

A driver names its account in `account_name`. An agent that Regular Staff cannot install says how a person does it in `installed_by_person`.

## Known limits

- In a browser, the empty app can show for a moment before the setup.
- A home that moves to another machine in the middle of its setup loses the file, so its setup ends.
