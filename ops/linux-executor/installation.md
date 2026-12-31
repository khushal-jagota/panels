# Install an extra Linux machine

A Linux executor is an extra machine that runs Workers for one home. It holds private credentials, workspaces, journals, and output, but no home database.

The machine must be Linux x86_64 with glibc 2.39 or newer, such as Debian 13, Ubuntu 24.04 or Fedora 44. The package includes Node 26. Install Python 3.11.8 or newer, `curl`, and a systemd user manager. Sign in to Tailscale on this machine. Provider sign-ins belong to this Linux account.

The home must run a released build. In Settings → Machines on the home, select **Add a machine**. Or, from a terminal with owner authority, run:

```sh
staff machine join-command "Linux server" --home https://HOME_ADDRESS
```

Each of the two registers a new machine and gives the join command and a private credential.

On the Linux machine, run the command. Paste the credential at the private prompt. Keep the credential out of command arguments and shell history. Then remove the temporary script:

```sh
rm -- "$regular_staff_join_script"
```

The join installs under `${XDG_DATA_HOME:-$HOME/.local/share}/regular-staff-machine`. The `data/` folder holds the credential and executor state. The `installation/releases/` folder holds versioned runtimes. The join enables `regular-staff-machine.service` and waits for the executor to reach the home.

Earlier joins keep `${XDG_DATA_HOME:-$HOME/.local/share}/panels/executor-typescript` and `panels-executor-typescript.service`. For an earlier join, substitute that folder and service in all commands below. Keep the `/data` suffix for `REGULAR_STAFF_EXECUTOR_ROOT`.

For service startup after reboot without an account login, an administrator must enable linger:

```sh
sudo loginctl enable-linger ACCOUNT_NAME
```

Check or stop the service with these commands:

```sh
systemctl --user status regular-staff-machine.service
journalctl --user -u regular-staff-machine.service
systemctl --user stop regular-staff-machine.service
```

A failed archive check blocks repeat downloads of that digest until a different release appears or the home restarts.

Do not join an initialized executor again. The join refuses existing data, releases, or service state.

For credential replacement, ask The Boss to run `staff machine replace-credential MACHINE_ID --json` and to write the answer to a file with mode `0600`. On a home with trusted sign-in, a terminal without an agent identity is refused. Transfer the file privately. Stop this service. Read the runtime's Node and entrypoint from the `ExecStart` line of `systemctl --user cat regular-staff-machine.service`, then install the credential into the same data folder:

```sh
REGULAR_STAFF_EXECUTOR_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/regular-staff-machine/data" \
  /path/to/node /path/to/runtime/server/executor/mac/entrypoint.ts \
  executor credential --file /path/to/replacement-credential.json
systemctl --user start regular-staff-machine.service
```

Keep disposable checks separate from live home data and executor settings.
