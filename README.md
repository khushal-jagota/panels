# Regular Staff

**An agent harness designed to reduce mental load.**

Run agents on your computer or server. Give them work, review what they produce, and talk to them from your phone. Regular Staff keeps the priorities, plans, conversations, and approvals together.

One home runs the server and keeps the work record in SQLite. The browser app, the [iPhone app](ios/) and the [Mac app](desktop/) connect to it. Agents run on the home or on joined machines and connect to their model providers.

## Use the agents you already use

Regular Staff supports Codex, Claude Code, Antigravity, OpenCode, Kilo Code, Qoder CLI, Mistral Vibe, Maki, Letta Code, MastraCode, Hermes Agent, Grok Build, GitHub Copilot CLI, Pi, Oh My Pi, Muse Code, fx, Kimi Code CLI, Cline and Factory Droid. A Ticket can also run in [Claude's cloud or Codex Cloud](docs/makers-clouds.md).

Regular Staff is free. It uses your existing agent logins, so you pay only your AI provider, on the plan that you already have. See [Codex authentication](https://developers.openai.com/codex/auth) and [Claude authentication](https://code.claude.com/docs/en/authentication).

Install each CLI on the machine that runs the agent and sign in as the account that runs it. After setup, refresh Backends in Settings and select the backend and a model. Keep the agent's session files and workspaces in place, or its conversations cannot resume.

### OpenCode

Install [OpenCode](https://opencode.ai/docs/cli/acp/). Put `opencode` on PATH or set `REGULAR_STAFF_OPENCODE_EXECUTABLE` to the full path. If your provider requires a login, run `opencode auth login`. Check the models with `opencode models`.

### Kilo Code

Install `@kilocode/cli` ([Kilo Code](https://github.com/Kilo-Org/kilocode)). Put `kilo` on PATH or set `REGULAR_STAFF_KILO_EXECUTABLE`. Configure a local provider or run `kilo auth login`. Check `kilo models`. Kilo 7.8.40 can report a session that does not load as an “OpenCode service failure”, although Kilo and OpenCode have separate sessions.

### Qoder CLI

Install `@qoder-ai/qodercli` ([Qoder CLI](https://docs.qoder.com/cli/acp)). Put `qoder` on PATH or set `REGULAR_STAFF_QODER_EXECUTABLE`. Use a dedicated home directory for the machine account that runs Qoder. Run `qoder login` there and check `qoder --list-models`. Settings are in `QODER_CONFIG_DIR` or `~/.qoder`. The server's `QODER_PERSONAL_ACCESS_TOKEN` is not passed on.

### Mistral Vibe

Install `mistral-vibe` ([Mistral Vibe](https://github.com/mistralai/mistral-vibe)). Put `vibe-acp` on PATH or set `REGULAR_STAFF_VIBE_EXECUTABLE`. Run `vibe --setup` or configure a local provider. Settings are in `VIBE_HOME` or `~/.vibe`.

When Regular Staff selects a different model, Vibe saves `active_model` in its `config.toml`. Later CLI sessions that share this home use it. Use a separate Vibe home if you need independent defaults. Vibe can retry for several minutes before a rate limit shows.

### Maki

Install [Maki](https://maki.sh/docs/acp/). Put `maki` on PATH or set `REGULAR_STAFF_MAKI_EXECUTABLE`. Run `maki auth login` and check `maki models`. If discovery reports “ACP connection closed”, run `maki --background-timeout 0 acp` in a terminal to see the startup error. Without a provider, Maki exits before the protocol starts.

With `--isolated-providers` or a custom `REGULAR_STAFF_MAKI_CONFIG_ROOT`, that root has its own login. Use the absolute path from the machine's `REGULAR_STAFF_MAKI_CONFIG_ROOT` as `root` below. Run the commands as the machine account.

```sh
root=/absolute/path/to/providers/maki
(
  unset XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME
  export HOME="$root" XDG_CONFIG_HOME="$root"
  maki auth login
  maki models
)
```

Maki works freely inside the workspace of its task. You choose its folders and project settings with [folder trust](https://maki.sh/docs/folder-trust/).

### MastraCode

Install `mastracode` from npm ([MastraCode](https://code.mastra.ai/headless)) with Node 22.19 or later. Put it on PATH or set `REGULAR_STAFF_MASTRACODE_EXECUTABLE`. Sign in through MastraCode and save your provider credentials there. Set `MASTRA_APP_DATA_DIR` if your installation does not use `~/.local/share/mastracode`. Keep that directory, including `panels-sessions` and `panels-unresolved`.

**Tool permissions are set in MastraCode.** Regular Staff uses the tools that you allow there. Set them there and not with the CLI flag `--permission-mode deny`, which does not stop file writes on its own.

**Stop leaves queued messages on hold.** The provider can continue after the local session ends. Check provider and tool activity before you start a fresh conversation. Resend only unfinished work.

### Letta Code

Install `@letta-ai/letta-code` 0.34.98 or later ([Letta Code](https://docs.letta.com/platform/cli/headless)). Put `letta` on PATH or set `REGULAR_STAFF_LETTA_EXECUTABLE`. Start Ollama on the same machine and install a model with tool support. Check that `letta model list --backend local` lists its `ollama/` handle. Settings are in `LETTA_CONFIG_DIR` or `~/.letta`, and `OLLAMA_BASE_URL` applies.

**Tool permissions are set in Letta.** The tools that you permit there run directly.

**Stop leaves messages on hold.** Letta can acknowledge an interrupt while the model still runs. A restart does not release the hold. Check the provider and local tools before you start a fresh conversation. Send only work that still needs to run.

### Hermes Agent

Install the Hermes CLI with ACP support. Put `hermes` on PATH or set `REGULAR_STAFF_HERMES_EXECUTABLE`. Run `hermes setup` and check that `hermes acp` starts. Settings are in `HERMES_HOME` or `~/.hermes`.

### Grok Build

Install the unified [Grok Build](https://docs.grok.com/build/overview) CLI, version 2.0.0 or later. Check that `grok --version` shows `[unified]`. Put `grok` on PATH or set `REGULAR_STAFF_GROK_EXECUTABLE`. Run `grok login` for hosted models and check `grok models`. Settings are in `GROK_HOME` or `~/.grok`.

### GitHub Copilot CLI

Install `@github/copilot` ([GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)). Put `copilot` on PATH or set `REGULAR_STAFF_COPILOT_EXECUTABLE`. Run `copilot login` or [configure a local provider](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models) in `providers.json`. Set `COPILOT_OFFLINE=true` for offline use. Check the models with `/model` in Copilot. Settings are in `COPILOT_HOME` or `~/.copilot`. Global Git settings and GitHub CLI configuration do not apply.

### Pi

Install `@earendil-works/pi-coding-agent` 1.1.0 or later ([Pi](https://pi.dev/)). Put `pi` on PATH or set `REGULAR_STAFF_PI_EXECUTABLE`. In Pi, use `/login` or [configure a local provider](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md). Check `/model`. Settings are in `PI_CODING_AGENT_DIR` or `~/.pi/agent`.

**Pi works as it does in your terminal.** Its tools read, write and run files directly, with the permissions of the machine account. It does not ask before each one. [Pi's security page](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md) has the details.

### Oh My Pi

Install [Oh My Pi](https://github.com/can1357/oh-my-pi) with ACP support. Put `omp` on PATH or set `REGULAR_STAFF_OMP_EXECUTABLE`. In `omp`, use `/login` or configure a local provider in `models.yml`. Check `/model`. Settings are in `~/.omp/agent`, or set `REGULAR_STAFF_OMP_HOME`. Keep it separate from Pi's `PI_CODING_AGENT_DIR`.

**Tool rules are set in Oh My Pi.** The commands that you allow there run directly.

### Muse Code

Install [Muse Code](https://dev.meta.ai/docs/muse-code). Put `muse` on PATH or set `REGULAR_STAFF_MUSE_EXECUTABLE`. Run `muse login`. Settings are in `~/.config/muse`. For a custom XDG configuration directory, set `REGULAR_STAFF_MUSE_CONFIG_ROOT` to its absolute path, the parent of `muse`. Cached models can appear while signed out.

### Kimi Code CLI

Install `@moonshot-ai/kimi-code` ([Kimi Code CLI](https://github.com/MoonshotAI/kimi-code)). Version 2.10.0 needs Node.js 24.15 or later. Put `kimi` on PATH or set `REGULAR_STAFF_KIMI_EXECUTABLE`. Check that `kimi --version` reports at least [2.9.0](https://github.com/MoonshotAI/kimi-code/pull/5357), because earlier versions can report a failed turn as successful. The [legacy Python CLI](https://moonshotai.github.io/kimi-code/en/guides/migration) also uses the name `kimi`.

Run `kimi login` or configure a provider in `~/.kimi-code/config.toml`. For a custom directory, set `KIMI_CODE_HOME` to its absolute path. Check `/model`. A provider filter can leave a completed turn with no reply or error.

### Cline

Run `npm install -g cline` ([Cline](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx)). Put `cline` on PATH or set `REGULAR_STAFF_CLINE_EXECUTABLE`. Run `cline auth` with Cline, Cline Pass or ChatGPT. A saved `openai-native` API key alone does not sign you in to Cline ACP. Settings are in `CLINE_DIR` or `~/.cline`.

### Factory Droid

Install the [Factory CLI](https://docs.factory.com/droid-exec/overview). Put `droid` on PATH or set `REGULAR_STAFF_DROID_EXECUTABLE`. Run `droid` and sign in. Settings are in `~/.factory`. For a separate profile, set `FACTORY_HOME_OVERRIDE` to the absolute path of the parent of `.factory`, for both login and Regular Staff. Droid 1.33.0 requires authentication before it lists models.

### fx

Install the [fx.sh coding agent](https://fx.sh/docs/using-fx/acp). Check that `fx --help` lists `acp`. If the JSON viewer also uses the name `fx`, set `REGULAR_STAFF_FX_EXECUTABLE` to the full path of the coding agent. Configure a provider, run `fx login` if it requires a login, and check `fx models`. Settings are in `FX_HOME` or `~/.fx`.

**Paste text from files into the message.** fx skips non-image attachment links. If a provider refuses a model, check the reply for the error. The turn can still show as complete.

## Work from your phone

[Join the Regular Staff for iPhone beta on TestFlight](https://testflight.apple.com/join/xggptFBx). See the [iPhone setup instructions](ops/mac-home/installation.md#regular-staff-for-iphone). You can also add the browser app to your home screen.

Your host needs to stay running and be reachable from your phone. Phone push notifications need HTTPS. On iPhone, the browser's notifications use the home-screen app.

## Run locally

Use the official public [home installer](ops/mac-home/installation.md) on Apple Silicon Mac or Linux x86_64. The download requires no GitHub login.
Use the [join command](ops/linux-executor/installation.md) to add another Mac or Linux machine. Regular Staff requires Tailscale when you connect from another device or add a machine.

A source checkout requires **Node.js 26** and npm:

```sh
git clone https://github.com/regularstaff/regular-staff.git
cd regular-staff

npm ci --prefix server
npm ci --prefix web
npm --prefix web run build

mkdir -p data/logs
node server/installation/database_main.ts "$PWD/data/planning.db"
node server/cli/main.ts serve
```

The second-to-last command creates a fresh database once. Open [localhost:8767](http://127.0.0.1:8767). The server binds to loopback. Configuration is in [`config.yaml`](config.yaml), with `REGULAR_STAFF_*` environment overrides. For example, `REGULAR_STAFF_PORT=8768 node server/cli/main.ts serve` selects another port. SQLite data and runtime files are under the gitignored `data/` directory by default.

Before you start agent work, install and sign in to the backend that you want to use:

- **Codex:** install the `codex` CLI and make it available on `PATH`.
- **Claude Code:** install the `claude` CLI and make it available on `PATH`. `REGULAR_STAFF_CLAUDE_EXECUTABLE` can select another executable.

Voice input uses Groq transcription. To enable it, add a Groq key with the name `Voice transcription` in Settings, Connections. This is separate from your agent subscription.

Ticket stages decide when work goes on and what waits for your review. What an agent can open on the computer is a separate choice, which you make in the settings of that agent. [Permissions](https://regularstaff.com/docs/permissions) shows how.

## Development

The server is in `server/` (TypeScript, Node, Fastify, SQLite) and the browser app is in `web/` (Svelte, Vite). [docs/README.md](docs/README.md) maps the documentation. Start with [`AGENTS.md`](AGENTS.md) for the checks and the working rules.
