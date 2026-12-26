# Regular Staff

**A Mac app where AI agents work for you like staff.**

Run them on your Mac, on your other computers and in the cloud, all from the same app. They get work done day and night, and you step in where you want to. You say what you want, for your code, your mail or anything else. Your agents do the work and check it, and what needs you comes to one place.

[**Download for macOS**](https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg) · [Docs](https://regularstaff.com/docs/) · [iPhone beta](https://testflight.apple.com/join/xggptFBx)

## Get the app

Download it, open it and press **Set up**. The app installs the rest in about a minute, and then asks for your first task. It runs on a Mac with an Apple chip and macOS 15 or newer.

Regular Staff is free. Your agents use the AI account that you have, such as Claude or ChatGPT, and its limits and billing apply.

## Run your agents in the cloud

Your agents work day and night with your laptop closed. Rent a Linux server from any company, choose **My server + this Mac** in the app, and give the server's address and password. The app sets it up, and you type no commands. [Install it](https://regularstaff.com/docs/install-it) says which server to choose, and how to do it without a Mac.

One task can also have a cloud computer of its own. Say "Run this task in the cloud", and it goes away when the task is done: [Cloud computers](https://regularstaff.com/docs/cloud-computers).

## Link your computers

Add another Mac or a Linux server, and your agents work across all of them. Tailscale, a free app, links the computers: sign in to the same account on each one. [More machines](https://regularstaff.com/docs/more-machines) shows how.

## Use the agents you already use

Regular Staff supports Codex, Claude Code, Antigravity, OpenCode, Kilo Code, Qoder CLI, Mistral Vibe, Maki, Letta Code, MastraCode, Hermes Agent, Grok Build, GitHub Copilot CLI, Pi, Oh My Pi, Muse Code, fx, Kimi Code CLI, Cline and Factory Droid.

In the app, open Settings, Backends and press **Sign in**. For most agents, this also installs them. [Set up an agent by hand](#set-up-an-agent-by-hand) has the details of each one.

## One place for accounts and permissions

Connect an account once, such as your mail or GitHub, and choose how it is used. Every agent starts with the same permissions, whichever computer it works on. There are more than 1,700 services: [Connections](https://regularstaff.com/docs/connections). For what agents do on the computer itself, see [Permissions](https://regularstaff.com/docs/permissions).

## Work from your phone

[Join the Regular Staff for iPhone beta on TestFlight](https://testflight.apple.com/join/xggptFBx), or add the browser app to your home screen, also on Android. Your phone reaches your Regular Staff through Tailscale too. [Your other devices](https://regularstaff.com/docs/your-other-devices) shows how, and [Notifications](https://regularstaff.com/docs/notifications) tells you how to hear when something needs you.

## For developers

The server is in `server/` (TypeScript, Node, Fastify, SQLite) and the browser app is in `web/` (Svelte, Vite). One home runs the server and keeps the work record in SQLite. The browser app, the [iPhone app](ios/) and the [Mac app](desktop/) connect to it. Agents run on the home or on joined machines and connect to their model providers. [docs/README.md](docs/README.md) maps the documentation. Start with [`AGENTS.md`](AGENTS.md) for the checks and the working rules.

### Install by command

The public [home installer](ops/mac-home/installation.md) runs on Apple Silicon Mac and Linux x86_64, and the download requires no GitHub login. The [join command](ops/linux-executor/installation.md) adds another Mac or Linux machine. Machines and other devices connect through Tailscale. A phone reaches the home while the home runs, and phone push notifications use HTTPS.

### Run from source

A source checkout requires **Node.js 22.18+ or 24** and npm:

```sh
git clone https://github.com/khushal-jagota/panels.git
cd panels

npm ci --prefix server
npm ci --prefix web
npm --prefix web run build

mkdir -p data/logs
node server/installation/database_main.ts "$PWD/data/planning.db"
node server/cli/main.ts serve
```

The second-to-last command creates a fresh database once. Open [localhost:8767](http://127.0.0.1:8767). The server binds to loopback. Configuration is in [`config.yaml`](config.yaml), with `PLAN_*` environment overrides. For example, `PLAN_PORT=8768 node server/cli/main.ts serve` selects another port. SQLite data and runtime files are under the gitignored `data/` directory by default.

Before you start agent work, install the CLI of the agent that you want to use, make it available on `PATH`, and sign in. For Claude Code, `PLAN_CLAUDE_EXECUTABLE` can select another executable.

Voice input uses Groq transcription. To enable it, add a Groq key with the name `Voice transcription` in Settings, Connections. This is separate from your agent subscription.

### Set up an agent by hand

Install each CLI on the machine that runs the agent and sign in as the account that runs it. See [Codex authentication](https://developers.openai.com/codex/auth) and [Claude authentication](https://code.claude.com/docs/en/authentication). After setup, refresh Backends in Settings and select the backend and a model. Keep the agent's session files and workspaces in place, so that its conversations can resume.

#### OpenCode

Install [OpenCode](https://opencode.ai/docs/cli/acp/). Put `opencode` on PATH or set `PLAN_OPENCODE_EXECUTABLE` to the full path. If your provider requires a login, run `opencode auth login`. Check the models with `opencode models`.

#### Kilo Code

Install `@kilocode/cli` ([Kilo Code](https://github.com/Kilo-Org/kilocode)). Put `kilo` on PATH or set `PLAN_KILO_EXECUTABLE`. Configure a local provider or run `kilo auth login`. Check `kilo models`. Kilo 7.8.40 can report a session that does not load as an “OpenCode service failure”, although Kilo and OpenCode have separate sessions.

#### Qoder CLI

Install `@qoder-ai/qodercli` ([Qoder CLI](https://docs.qoder.com/cli/acp)). Put `qoder` on PATH or set `PLAN_QODER_EXECUTABLE`. Use a dedicated home directory for the machine account that runs Qoder. Run `qoder login` there and check `qoder --list-models`. Settings are in `QODER_CONFIG_DIR` or `~/.qoder`. The server's `QODER_PERSONAL_ACCESS_TOKEN` is not passed on.

#### Mistral Vibe

Install `mistral-vibe` ([Mistral Vibe](https://github.com/mistralai/mistral-vibe)). Put `vibe-acp` on PATH or set `PLAN_VIBE_EXECUTABLE`. Run `vibe --setup` or configure a local provider. Settings are in `VIBE_HOME` or `~/.vibe`.

When Regular Staff selects a different model, Vibe saves `active_model` in its `config.toml`. Later CLI sessions that share this home use it. Use a separate Vibe home if you need independent defaults. Vibe can retry for several minutes before a rate limit shows.

#### Maki

Install [Maki](https://maki.sh/docs/acp/). Put `maki` on PATH or set `PLAN_MAKI_EXECUTABLE`. Run `maki auth login` and check `maki models`. If discovery reports “ACP connection closed”, run `maki --background-timeout 0 acp` in a terminal to see the startup error. Without a provider, Maki exits before the protocol starts.

With `--isolated-providers` or a custom `PLAN_MAKI_CONFIG_ROOT`, that root has its own login. Use the absolute path from the machine's `PLAN_MAKI_CONFIG_ROOT` as `root` below. Run the commands as the machine account.

```sh
root=/absolute/path/to/providers/maki
(
  unset XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME
  export HOME="$root" XDG_CONFIG_HOME="$root"
  maki auth login
  maki models
)
```

Review project settings before you [trust a folder](https://maki.sh/docs/folder-trust/). Maki writes inside the workspace without a prompt.

#### MastraCode

Install `mastracode` from npm ([MastraCode](https://code.mastra.ai/headless)) with Node 22.19 or later. Put it on PATH or set `PLAN_MASTRACODE_EXECUTABLE`. Sign in through MastraCode and save your provider credentials there. Set `MASTRA_APP_DATA_DIR` if your installation does not use `~/.local/share/mastracode`. Keep that directory, including `panels-sessions` and `panels-unresolved`.

You choose in MastraCode which tools go ahead without approval, and project settings count too. The CLI flag `--permission-mode deny` alone does not stop file writes.

**Stop leaves queued messages on hold.** The provider can continue after the local session ends. Check provider and tool activity before you start a fresh conversation. Resend only unfinished work.

#### Letta Code

Install `@letta-ai/letta-code` 0.34.98 or later ([Letta Code](https://docs.letta.com/platform/cli/headless)). Put `letta` on PATH or set `PLAN_LETTA_EXECUTABLE`. Start Ollama on the same machine and install a model with tool support. Check that `letta model list --backend local` lists its `ollama/` handle. Settings are in `LETTA_CONFIG_DIR` or `~/.letta`, and `OLLAMA_BASE_URL` applies.

You choose in Letta which tools go ahead without a prompt.

**Stop leaves messages on hold.** Letta can acknowledge an interrupt while the model still runs. A restart does not release the hold. Check the provider and local tools before you start a fresh conversation. Send only work that still needs to run.

#### Hermes Agent

Install the Hermes CLI with ACP support. Put `hermes` on PATH or set `PLAN_HERMES_EXECUTABLE`. Run `hermes setup` and check that `hermes acp` starts. Settings are in `HERMES_HOME` or `~/.hermes`.

#### Grok Build

Install the unified [Grok Build](https://docs.grok.com/build/overview) CLI, version 2.0.0 or later. Check that `grok --version` shows `[unified]`. Put `grok` on PATH or set `PLAN_GROK_EXECUTABLE`. Run `grok login` for hosted models and check `grok models`. Settings are in `GROK_HOME` or `~/.grok`.

#### GitHub Copilot CLI

Install `@github/copilot` ([GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)). Put `copilot` on PATH or set `PLAN_COPILOT_EXECUTABLE`. Run `copilot login` or [configure a local provider](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models) in `providers.json`. Set `COPILOT_OFFLINE=true` for offline use. Check the models with `/model` in Copilot. Settings are in `COPILOT_HOME` or `~/.copilot`. Global Git settings and GitHub CLI configuration do not apply.

#### Pi

Install `@earendil-works/pi-coding-agent` 1.1.0 or later ([Pi](https://pi.dev/)). Put `pi` on PATH or set `PLAN_PI_EXECUTABLE`. In Pi, use `/login` or [configure a local provider](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md). Check `/model`. Settings are in `PI_CODING_AGENT_DIR` or `~/.pi/agent`.

Pi goes ahead without prompts: its tools [read, write and execute files](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md) as the machine account. You set its reach by choosing the account that runs it.

#### Oh My Pi

Install [Oh My Pi](https://github.com/can1357/oh-my-pi) with ACP support. Put `omp` on PATH or set `PLAN_OMP_EXECUTABLE`. In `omp`, use `/login` or configure a local provider in `models.yml`. Check `/model`. Settings are in `~/.omp/agent`, or set `PLAN_OMP_HOME`. Keep it separate from Pi's `PI_CODING_AGENT_DIR`.

Its tool rules decide which commands go ahead without a prompt.

#### Muse Code

Install [Muse Code](https://dev.meta.ai/docs/muse-code). Put `muse` on PATH or set `PLAN_MUSE_EXECUTABLE`. Run `muse login`. Settings are in `~/.config/muse`. For a custom XDG configuration directory, set `PLAN_MUSE_CONFIG_ROOT` to its absolute path, the parent of `muse`. Cached models can appear while signed out.

#### Kimi Code CLI

Install `@moonshot-ai/kimi-code` ([Kimi Code CLI](https://github.com/MoonshotAI/kimi-code)). Version 2.10.0 needs Node.js 24.15 or later. Put `kimi` on PATH or set `PLAN_KIMI_EXECUTABLE`. Check that `kimi --version` reports at least [2.9.0](https://github.com/MoonshotAI/kimi-code/pull/5357), because earlier versions can report a failed turn as successful. The [legacy Python CLI](https://moonshotai.github.io/kimi-code/en/guides/migration) also uses the name `kimi`.

Run `kimi login` or configure a provider in `~/.kimi-code/config.toml`. For a custom directory, set `KIMI_CODE_HOME` to its absolute path. Check `/model`. A provider filter can leave a completed turn with no reply or error.

#### Cline

Run `npm install -g cline` ([Cline](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx)). Put `cline` on PATH or set `PLAN_CLINE_EXECUTABLE`. Run `cline auth` with Cline, Cline Pass or ChatGPT. A saved `openai-native` API key alone does not sign you in to Cline ACP. Settings are in `CLINE_DIR` or `~/.cline`.

#### Factory Droid

Install the [Factory CLI](https://docs.factory.com/droid-exec/overview). Put `droid` on PATH or set `PLAN_DROID_EXECUTABLE`. Run `droid` and sign in. Settings are in `~/.factory`. For a separate profile, set `FACTORY_HOME_OVERRIDE` to the absolute path of the parent of `.factory`, for both login and Regular Staff. Droid 1.33.0 requires authentication before it lists models.

#### fx

Install the [fx.sh coding agent](https://fx.sh/docs/using-fx/acp). Check that `fx --help` lists `acp`. If the JSON viewer also uses the name `fx`, set `PLAN_FX_EXECUTABLE` to the full path of the coding agent. Configure a provider, run `fx login` if it requires a login, and check `fx models`. Settings are in `FX_HOME` or `~/.fx`.

**Paste text from files into the message.** fx skips non-image attachment links. If a provider refuses a model, check the reply for the error. The turn can still show as complete.
