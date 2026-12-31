# Linux executor

This folder builds, installs and joins the machine code for a Linux x86_64 machine. The package includes Node 26. Older Linux supervisors start the new entry point with their original Node. The entry point switches to the packaged Node before it loads native modules. The user service is `panels-executor-typescript.service`. Its default root is `${XDG_DATA_HOME:-$HOME/.local/share}/panels/executor-typescript`, and `REGULAR_STAFF_EXECUTOR_ROOT` selects another data directory. See the [installation procedure](../../../ops/linux-executor/installation.md).

To get a join command with a new machine credential:

```sh
staff machine join-command NAME --home URL
```

The saved server address in `server-link.json` takes precedence over the address in the service file. To check and save another address:

```sh
staff executor server-address --url https://server.example
```
