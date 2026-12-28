# Linux executor

This folder builds, installs and joins the machine code for a Linux x86_64 machine. The machine needs Node 22 (22.18 or newer). A newer major can load the native modules incorrectly. The user service is `panels-executor-typescript.service`. Its default root is `${XDG_DATA_HOME:-$HOME/.local/share}/panels/executor-typescript`, and `PLAN_EXECUTOR_ROOT` selects another data directory. See the [installation procedure](../../../ops/linux-executor/installation.md).

To get a join command with a new machine credential:

```sh
panels machine join-command NAME --home URL
```

The saved server address in `server-link.json` takes precedence over the address in the service file. To check and save another address:

```sh
panels executor server-address --url https://server.example
```
