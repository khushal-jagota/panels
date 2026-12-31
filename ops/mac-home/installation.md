# A home on Mac or Linux

One command installs the server and machine code on Apple Silicon or Linux x86_64.
The server holds the record. Machine code runs as a separate service on the same account.
The installer connects the two through the local executor link, without a credential prompt. The Mac home runs in your graphical login session.
Logout stops the Mac home. Sleep makes it unreachable. Linux uses a systemd user service.
On Linux, setup turns on user lingering, so that the home and its backup stay available after logout.
Regular Staff requires Tailscale for supported use from other devices and for extra machines.
A release home runs the TypeScript server and supports updates and rollback.
The home supplies native previews, metrics, maintenance, and stall alarms.
One Regular Staff instance can own the account skills in one OS account.
Use a separate OS account for another instance, including an executor with a different record.
A disposable test home can share an account with `--isolated-providers --skip-command-link`, a separate root, service prefix, and port.
Use only its private provider folders. Use its absolute `ROOT/app/bin/panels` command.
The test home does not create, replace, or remove the account command.

## Set up on a Mac with the app

On an Apple Silicon Mac, the Regular Staff app can set up the home with no terminal and no Python. Choose **On this Mac**, then **No, install it**, then **Set up**. The app downloads the same trusted release as the command below, about 260 MB, and runs its installer with the default root, service name and port. Then it opens the home. The steps under [After the install](#after-the-install) still apply. See [the desktop app](../../docs/desktop.md#set-up-on-this-mac).

## Install with one command

The server release carries its own Node. The command needs only Python 3.11.8 or newer. The Mac requires macOS 15 or newer.
Linux requires x86_64, glibc 2.39 or newer, and an active systemd user manager. The name of the system stops nobody. We test Ubuntu 24.04 and 26.04, Debian 13, Fedora 44 and 45, and Mint 22. On a system that is not one of these and is not built on one of these Ubuntu or Debian versions, setup says that we did not test it, and goes on.
An install needs free disk of 1 GiB, which the installer always keeps free, and about 11 times the size of the download. Setup reads that size from the release, and checks the system, the processor and the disk before the download. If there is too little space, it names the disk and the space that it needs.
On Linux it downloads and unpacks in `~/.cache`, or in `XDG_CACHE_HOME` or `TMPDIR` if you set one, and then removes those files. The installer turns on lingering before it writes anything. If the system does not allow that, setup gives the command for it.

Mac release jobs use bundled tools, resolved provider CLI directories, common user bins, and standard system directories.
The bundled Node directory precedes provider directories.
Jobs do not inherit the entire installation shell PATH. Direct use of the packaged installer preserves an explicit `REGULAR_STAFF_CLAUDE_EXECUTABLE`.
On Linux, use the machine account's `~/.local/bin` or the system bin directories for provider commands you install yourself.

Setup uses the host's time zone for attention and daily measures. To choose a different IANA time zone, add an option like `--time-zone Asia/Tokyo` after `home` at the end of the command.

```sh
python3 -I -c '
import runpy, sys, tempfile, urllib.request as web
try:
    https = web.OpenerDirector()
    for part in (web.ProxyHandler, web.HTTPSHandler, web.HTTPRedirectHandler,
                 web.HTTPErrorProcessor, web.HTTPDefaultErrorHandler, web.UnknownHandler):
        https.add_handler(part())
    file = tempfile.NamedTemporaryFile()
    file.write(https.open("https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_install.py", timeout=30).read())
    file.flush()
except BaseException:
    sys.exit("The download did not start. Check the internet connection and the free space on the disk, then run the command again.")
with file:
    runpy.run_path(file.name, run_name="__main__")
' home
```

To add an option, write it after `home` at the end.

The command uses HTTPS only, also after a redirect. It keeps the installer in a private temporary file, which goes at the end.
It uses the official public releases. Anyone can download them without a GitHub login.
It selects the newest [trusted release](../../docs/deployment.md#which-release-is-trusted) that has a package for this machine.
It checks the publication identity, target, and archive checksum before it executes the sealed installer.
It refuses an existing installation root, service name, or occupied port. It also refuses a Mac account that already does work for another home.
If the home in that root is off, or a part of it is, the command turns it on again and changes nothing else.
It also refuses if a numbered folder next to the root, such as `RegularStaff-2`, holds a server that moved back to this machine.
Before download, it checks that the full path to `data/executor-link/server.sock` fits in 103 UTF-8 bytes.
On a Mac, if the default path is too long, the installer tries `~/Library/Application Support/PanelsHome` with the new service name. If neither path fits, choose a shorter `--root`.
It starts only the new server and machine code.
It checks the exact release health and an accepted machine connection before it reports its address. On a computer with a desktop, it then opens that address in the browser.
It writes a small command to `~/.local/bin/panels` that runs the installed app. If a command is already there, it stays, and the installer names this home's own command, `app/bin/panels` in the installation root.

The Mac default root is `~/Library/Application Support/RegularStaff`. The service name is `com.regularstaff.home`.
Linux uses `~/.local/share/regular-staff-home` and the user service `com.regularstaff.home.service`.

Earlier homes keep `~/Library/Application Support/PanelsHome` on Mac or `~/.local/share/panels-home` on Linux. They keep `com.panels.home` as the service label and `staff` as the server account if setup created it.
In the examples below, use the actual folder and service label of your home, including any number after a move. On a Mac, check both values in `data/mac-home-installation.json` inside the home. The folder alone does not tell you the label.

Both hosts schedule the backup at 02:30 each day, maintenance at 03:15 each day, and the stall watchdog every 30 seconds.
Linux uses a user service and timer for each job, for example `com.regularstaff.home.backup.service` and `com.regularstaff.home.backup.timer`.
The server service and its separate machine service restart 5 seconds after an exit. Each gets 90 seconds to stop.
Each update writes the home's service files again from the new release and keeps their environment.
On Linux, put your own settings in a drop-in file, for example `com.regularstaff.home.service.d/local.conf`.
Apple Silicon registers the server and machine jobs for this installation and future logins.
The machine job uses the server label plus `.machine`, for example `com.regularstaff.home.machine`.
Linux adds `.service` to that label.
The machine state stays under `machine/data` in the installation root.
Its runtime snapshot stays under `machine/runtime`, separate from the server app and data.
The home binds to loopback port 8767. Select another port with `--port`.
Use `--root` and `--service` for a separate installation.
The installer runs with the bundled Node from the retained release. Its service can restore that release if the new home fails its trial.

For an already downloaded publication you trust, download the installer to a file. Run it with the local archive and receipt:

```sh
python3 ./regular_staff_install.py home --time-zone America/New_York --archive /path/to/panels-app.tar.gz --receipt /path/to/publication.json
```

Use the Mac home publication on Mac and the Linux home publication on Linux.
The receipt must match the exact archive. Do not use an executor archive for a home.
The server archive supplies both programs at the same revision. A second download is not required.
Use `--isolated-providers` for disposable checks. It prevents account skill links and uses private provider folders.
If setup fails, it stops its new machine job before the server jobs.
It removes only its created root, links, and unit files.
After a power loss during setup, the root keeps the file `installation-unfinished.json`. The Mac app then offers to remove that root and start again.
Existing roots and services remain untouched. If cleanup cannot confirm a stopped job, setup retains its files and reports that job.
No existing home is restarted or replaced. Updates still use the owner Update action.
Mac updates stop this installation's home and auxiliary jobs before replacement.
They restore the previously loaded auxiliary jobs after exact release health passes.
An update also supplies maintenance and watchdog jobs to older two-job homes, with the same login persistence choice.
Foreign login links cause an error and remain unchanged.
An auxiliary restart failure after accepted health does not restore the previous database.

## Put Regular Staff on a Linux server

A rented Linux x86_64 server with systemd can hold the home. One script does the install and
step 4 below for you. Run it as root, or with sudo:

```sh
curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_server_setup.sh | sudo sh
```

The server must have glibc 2.39 and Python 3.11.8 or newer, for example Debian 13 or Ubuntu 24.04.
A server without `apt-get`, such as Fedora, must also have `git` and cron already. The script makes a `regularstaff` user with lingering and installs the home as that
user. If that user cannot run `git`, the script installs it from the distribution's own packages.
It installs Tailscale with Tailscale's own script and runs `tailscale up`. Open the sign-in
address that it prints, and sign in as the owner.
The Tailscale login that adds the server becomes the allowed login. The server's Tailscale
name becomes the origin. The script writes the three trusted ingress settings, restarts the
home, checks that it refuses a loopback caller, and runs `tailscale serve`. If your tailnet has no HTTPS
certificates yet, it prints an address to turn them on and waits. Add `-s -- --time-zone ZONE`
after `sh` to choose the home's time zone.

The script looks at the server before its first change. It changes nothing if a home is already
there, also under another user, if port 8767 is in use, if Tailscale Serve already shares
something at the same address, or if the server is too small. It needs 5 GB of free disk and
2 GB of memory. If a setup did not finish, run the command again. It continues also after a lost
connection or a stop during the install. After a restart of the server during the install, the installer
first removes what the broken install left. It refuses if an install still runs or if the folder holds
work. A note in `/var/lib/regular-staff-setup` names the home
that the setup made and its settings. If the server stopped after the home was complete, the next run
writes the start files that are missing and starts the parts that do not run. It removes nothing. A
home that ran and is off now stays off.

In some cases the note does not fit the home. The script then says that a home is already there,
and changes nothing. This happens if you changed the settings, installed the home again or turned
Serve on yourself. Then finish by hand with "Reach the home from a different device" below.

The desktop app does the same with the server's address and password, or with the Mac's own
SSH key. It runs this script as a system job, shows each step, and signs out. It never saves
the password. It remembers the server's host key at the first connection, and sends no password
if the key changed. The server must join the same Tailscale account as the Mac.

Make the first project with the Chief, because a terminal on the server is not the owner.

## Keep Linux services running

On Linux, the home and the machine code run under the service manager of their user (`systemd --user`). If a program ends that manager, everything under it ends. Two parts help:

- **Comeback.** The machine code keeps one line in the user's crontab. Each minute, cron looks if the manager ended and starts it again. This needs no password, but it needs cron. Without the protection below, it can wait until you log out of that computer, for example from an SSH connection. If you stop the manager on purpose, it comes back too, unless you first run `loginctl disable-linger`. A normal stop of one service stays a stop.
- **Protection.** After one administrator command, the manager ignores a plain `kill` and `systemctl --user exit`. The command restarts nothing, and installs cron if it is missing. It also gives the comeback to root (`/etc/cron.d/`), which then works while you are logged in to that computer too:

```sh
curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_keep_running.sh | sudo sh -s -- USER
```

`USER` is the user that runs Regular Staff on that computer. The server setup above and the setup of a cloud computer run it for you. The installer prints it on other Linux computers. A home from before this change gets the comeback with its next update, and you run the command once.
A forced kill (`kill -9`) still ends everything, and then the comeback helps. The removal of a machine takes its crontab line away. An install that stops before its end and [turn off](#turn-the-home-off-and-on) do that too. After turn on, the machine code writes the line again. The protection stays, because other services of the user can need it. `--remove` before `USER` undoes it.

A Mac needs neither part. There the manager is launchd, which belongs to the system.

## After the install

The installer prints the local address. Do these steps in this order. Each step names how to check it.

### 1. Install an agent and sign in

A release holds no agent. A new home opens at "Choose your agents". Later, open Settings → Backends. In both places, Sign in also installs the agent. For a few agents, the page shows a command to run instead. The agent and its sign-in belong to this machine, in the account that runs the home. The server never holds a provider login.

A copy that you installed yourself, and its sign-in, are used as they are. The page shows the version and the sign-in of each agent.

### 2. Choose the model of the Chief and the Managers

A new home starts the Chief and the Managers on Codex. If you use a different provider, open Settings → Agents. Choose a model for the Chief of Staff and for the Manager role. Workers take their model from their Worker type in Settings → Workers.

### 3. Make the first project

A new home has no projects. The browser app shows projects but does not make them. Make one with the `staff` command:

```sh
staff project create --name "My project" --repository-url https://github.com/OWNER/REPO.git
```

The installer puts `staff` in `~/.local/bin`. If the installer said that this folder is not on your path, add it first. If it said that another `staff` command stays, use the path that it gave. If you chose a `--port`, set `REGULAR_STAFF_SERVER_URL=http://127.0.0.1:PORT` before you use `staff`. Check with `staff project list`.

Make the first project before step 4. After step 4, whether you or the app did it, the home trusts only the Tailscale login, and a terminal on this machine is no longer the owner. Then ask the Chief to make each new project.

For code on GitHub, connect GitHub once in Settings, Connections. All machines use that [connection](../../docs/github.md). For a private repository on another host, configure Git access for each machine account that runs its Tickets, and check it with `git ls-remote` before you start a Ticket.

### 4. Reach the home from a different device

The home listens on loopback. Tailscale Serve supplies HTTPS and the caller's login from your other devices.

On a Mac, the Regular Staff app can do this step for you. In Settings, choose Add iPhone, or Add a machine and Continue. Then choose Turn on sharing. The app takes the login and address from Tailscale. The home restarts once. Turn on MagicDNS and HTTPS certificates for your tailnet first, or the app asks you to. The steps below do the same by hand, and they are the way for a Linux home.

Configure owner access before you start Serve. Until the settings take effect, the server treats loopback callers as the owner.

1. Install Tailscale and sign in. Turn on MagicDNS and [HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) for your tailnet.
2. Find the home's full DNS name in the Tailscale admin console. Use `https://` and that name as the origin.
3. Add the following entries inside the JSON object in the installation's `data/config.yaml`. Keep the existing entries.

   ```json
   "trusted_ingress_provider": "tailscale",
   "trusted_ingress_allowed_login": "you@example.com",
   "trusted_ingress_canonical_origin": "https://MACHINE.TAILNET.ts.net"
   ```

   Set the allowed login to the exact Tailscale login for the owner.
4. Restart the home. On Linux, run `systemctl --user restart com.regularstaff.home.service` with your home service name. On Mac, use the stop and start steps below.
5. Check that the owner-only endpoint below answers `agent_forbidden` on loopback. The empty request cannot create a machine.

   ```sh
   curl --silent --show-error \
     --header 'Content-Type: application/json' --data '{}' \
     http://127.0.0.1:8767/api/machines/join-command
   ```

   Use your home port if it differs. If the answer has another code, such as `validation`, keep the route closed and check the settings.
6. Run `tailscale serve --bg http://127.0.0.1:8767` with your home port. Check the origin with `tailscale serve status`.

If you give the Mac a new name in Tailscale later, open the Regular Staff app on that Mac and choose Use the new name. On a Linux home, change `trusted_ingress_canonical_origin` in step 3, then do steps 4 to 6 again. Your other devices then need the new address. A second machine that runs Workers must be installed again.

Open the HTTPS address on a different device signed in to the allowed login. See [authority](../../docs/authority.md) for what the login decides.

### 5. Updates

Only the owner can press **Update** when the app shows a release. A fresh install supplies no GitHub credential. It needs a home release with public update support to fetch updates anonymously. See [deployment](../../docs/deployment.md).

### 6. Add a second machine

A second machine runs Workers for this home. Finish step 4 first. Sign in to Tailscale on the second machine. On the home, open Settings → Machines and add the machine.

From a terminal with owner authority, the equivalent command is:

```sh
staff machine join-command "Second machine" --home https://MACHINE.TAILNET.ts.net
```

Run the printed command on the other machine. The same command supports Linux x86_64 and Apple Silicon.
See the [Linux installation notes](../linux-executor/installation.md) or [Apple Silicon installation notes](../mac-executor/typescript-installation.md).
The new machine signs in to its own providers, as in step 1.

#### If the home gets a new address

A second machine follows a moved server by itself. It cannot follow a new Tailscale name, because nothing answers under the old one. The home then shows the machine as away.

1. On the home, open Settings → Machines. Under the machine that is away, open "Does Regular Staff have a new address?" and copy the line.
2. On that machine, run the line in the account that runs Regular Staff.

The machine asks the new address who answers there. It saves the address only for the same home, and then connects by itself. It needs no new installation and no new credential. The line holds no secret.

The line fits a standard installation. For another one:

- **Linux:** the program is `bin/panels` in the folder that `REGULAR_STAFF_APP_ROOT` names in `~/.config/systemd/user/regular-staff-machine.service`. If `REGULAR_STAFF_EXECUTOR_ROOT` in that file is not `~/.local/share/regular-staff-machine/data`, set the same variable before you run the line. Earlier joins use `panels-executor-typescript.service` and `~/.local/share/panels/executor-typescript/data`.
- **Mac:** the program is `"$HOME/Library/Application Support/RegularStaffMachineProgram/bin/panels"`.

## Regular Staff for iPhone

[Join the Regular Staff beta on TestFlight](https://testflight.apple.com/join/xggptFBx) on your iPhone. The native app requires iOS 18 or later.

Set up [remote access](#4-reach-the-home-from-a-different-device) for your Regular Staff home first. Sign in to Tailscale on your iPhone with the allowed login. In Regular Staff, enter your home's HTTPS address from Tailscale Serve and tap **Continue**. Use the same address you open in Safari.

## Turn the home off and on

Off means that no part of the home runs, no agent of its machine code runs, and nothing of it starts at the next login. All files stay. Regular Staff keeps no record of "off": the system says it. On a Mac, the login folder has no file of the home and launchd has no job of it. On Linux, no unit of the home is enabled or active.

There is no button yet. The home's own program reads one request and prints one answer, each as one line of JSON:

```sh
# Substitute your installed folder if it differs.
case "$(uname -s)" in
  Darwin) cd "$HOME/Library/Application Support/RegularStaff" ;;
  Linux) cd "$HOME/.local/share/regular-staff-home" ;;
esac
echo '{"command":"list"}' | app/node/bin/node app/server/installation/home_control_main.ts
echo "{\"command\":\"turn_off\",\"root\":\"$PWD\"}" | app/node/bin/node app/server/installation/home_control_main.ts
echo "{\"command\":\"turn_on\",\"root\":\"$PWD\"}" | app/node/bin/node app/server/installation/home_control_main.ts
```

| Answer | Meaning |
|---|---|
| `homes` | Each home of this account: folder, service, address and state. The state is `on`, `off`, `partly` or `moved`. A damaged home is left out, with its reason on stderr. `removals` names each removal beside the usual folders that is not at its end. `finish_removal` ends it. |
| `off` | The home is off. |
| `on` | The home answers at `address`. |
| `refused` | Nothing changed. `reason` says why and what to do. |
| `not_finished` | A part or an agent still runs after its stop limit, the home does not answer, or launchd or systemd stopped answering. `reason` says what is left. The same request goes on from there. |

- Each request can run again, also after a crash. The home leaves the login before anything stops, so a restart in the middle starts nothing.
- Both refuse while an update that a person started, an update of the machine code, or a move of the server runs. An update or move that is stuck does not stop them. After turn on, the home repairs it as after a crash. A background download of a release does not stop them.
- If launchd or systemd does not answer, nobody knows what runs. Then both refuse, and the list ends with an error. On Linux, `systemctl --user` needs `XDG_RUNTIME_DIR`. The program sets it when the shell does not, for example after `su`.
- Turn off refuses a home in a folder that a person chose. Both refuse a home that moved to another computer.
- Turn off stops only the machine code that works for this home. A second home and a machine that works for a home elsewhere go on.
- The install command turns on a home that is off.

### The switch in Login Items on a Mac

A new home shows one row, "Regular Staff", in System Settings, General, Login Items & Extensions. Its switch is for all five jobs of the home. Two new homes of one account share this row and its switch. A home from an older installer has a row and a switch for each job: "panels" four times and "sh" one time. An update does not change that.

- **Off:** macOS stops the home and its machine code at once, and all agents stop with them. At the next login, nothing of the home starts. All files stay.
- **On again:** turn on the same switch. macOS starts all five jobs at once, and the home answers after a few seconds. It needs no new login.
- **`turn_on` from above does not move the switch.** If the switch is off, `turn_on` starts the home only until the next login. Then the home is off again. Turn on the switch.
- **When the app is in the Trash,** the home goes on. macOS can then show two rows with the name "Regular Staff". Set both switches the same way.

## Look at the work, and remove the home

Run the first two commands from the home folder. Use the last command only to finish an interrupted removal. Replace the Linux example path with the original home folder and use the control program from a working home or a newer package.

```sh
echo "{\"command\":\"look_at_work\",\"root\":\"$PWD\"}" | app/node/bin/node app/server/installation/home_control_main.ts
echo "{\"command\":\"remove\",\"root\":\"$PWD\"}" | app/node/bin/node app/server/installation/home_control_main.ts
echo "{\"command\":\"finish_removal\",\"root\":\"$HOME/.local/share/regular-staff-home\"}" | <program of the home, or of a newer package>
```

**Look** changes nothing. It prints one line `work_part` as soon as each count is ready, and then one line `work` with all of them. The counts are `open_tickets`, `running_agents`, `other_machines` and `folders`. A part has a `count`, or `failed` with the reason. Never read `failed` as zero. With many folders this can take minutes. Ctrl-C stops it. `folders` counts code that is not on its remote and files in folders without Git. It does not count the notes of Managers and The Boss.

**Remove** has these steps:

1. It checks all that can refuse. A refusal changes nothing.
2. It turns the home off, with proof.
3. It writes `home-removal.json` in the home's folder: all that belongs to this home outside that folder, each with its proof.
4. It signs out the agent accounts that a person added to this home.
5. It renames the folder to `<folder>.removing`. **This is the point of no return.** Before it, the home is whole and can start again, and a new try is `remove`. After it, a new try is `finish_removal`, and it goes on to the end.
6. It deletes what the list names and what still has its proof, and then all in the folder but the program and the list.
7. It renames the folder to `<folder>.removed` and answers `removed`. The caller then deletes that folder.

| Answer | Meaning |
|---|---|
| `removed` | Delete `folder`. `left` names each thing that stays, with its reason. |
| `refused` | Nothing changed. |
| `not_finished` | `reason` says if the home still can start. `try_again` names the request that goes on: `remove` before the rename, `finish_removal` after it. |

- **`remove` means the home that is there now.** `finish_removal` only ends a removal that passed the rename. A person can install or restore a home in the same folder while an old removal is not at its end. `finish_removal` never touches that home, and leaves and names each thing outside that this home can use. `remove` refuses there until the old removal is at its end. For a removal that `list` names in `removals`, always send `finish_removal`.
- It refuses while a disk or another folder is mounted inside the home, and names it, because the deletion would go into it.
- If it stops after the sign-out and before the rename, the home can start, but the added agent accounts can need a new sign-in.
- A home with a broken program, or one without this command: send the request to the program of a newer unpacked package. `root` names the home.
- It refuses while an update or a move runs, and for a home that moved. It also refuses a home whose machine code is in another folder, as after a move back.
- It never follows a link out of the folder. A file without proof stays, and `left` names it.
- The agents, their own sign-ins, Git, Tailscale and "stay on after logout" stay. So do backups in another folder.
- On Linux, the files of an administrator in `/etc` stay. `regular_staff_keep_running.sh --remove <account>` deletes them.
- In Tailscale, only the entries for the port of this home go.

## Stop, restart, and backup

Set the root and label for the home you want to stop. These examples use the Mac defaults. Check both values in the installation record first.

```sh
export REGULAR_STAFF_ROOT="$HOME/Library/Application Support/RegularStaff"
export REGULAR_STAFF_LABEL=com.regularstaff.home
```

Before stop, record the server and machine process identities.
Stop the exact jobs, with the machine job first:

```sh
for suffix in machine maintenance stall-watchdog backup; do
  launchctl bootout "gui/$(id -u)/$REGULAR_STAFF_LABEL.$suffix"
done
launchctl bootout "gui/$(id -u)/$REGULAR_STAFF_LABEL"
```
Wait until `launchctl print "gui/$(id -u)/$REGULAR_STAFF_LABEL"` reports that the job is absent.
Check that the recorded server and machine processes ended and that the port has no listener.
If the stop exceeds 30 seconds, record the output and stop. Do not bootstrap a replacement until these checks pass.
Apply the same job-absence and recorded-process checks to every machine and auxiliary label before reload.
Start the server first, then the machine and auxiliary jobs. This is also the ordinary service restart route.

```sh
launchctl bootstrap "gui/$(id -u)" "$REGULAR_STAFF_ROOT/agents/$REGULAR_STAFF_LABEL.plist"
for suffix in machine backup maintenance stall-watchdog; do
  launchctl bootstrap "gui/$(id -u)" "$REGULAR_STAFF_ROOT/agents/$REGULAR_STAFF_LABEL.$suffix.plist"
done
```

In a home that shows one row in Login Items, launchd starts the signed program `app/launcher/Panels TypeScript.app`, and that program starts the supervisor. It passes the stop on and gives launchd the exit code or the signal. In an older home, launchd starts the supervisor. In both, the hard death of each of these processes also removes the app and permits a fresh start.

To remove the installation, first complete those stop checks for all five labels.
Remove only login symlinks whose targets equal this installation's generated plists.
Do not remove foreign entries, provider folders, or data during job removal.
Keep the installation folder until all recorded jobs and processes retire.

Run a backup now with `launchctl kickstart "gui/$(id -u)/$REGULAR_STAFF_LABEL.backup"`.
Check `logs/backup.stderr.log` and `logs/backup.stdout.log`, then inspect the snapshot under `data/backups/`.
The snapshot contains the database, Worker settings, and managed skills. It excludes uploads, Ticket files, and provider homes.
Retain a separate copy of those files when you need them. Database restore does not restore provider authentication.

Restore a backup of an earlier home under the same account name and in the same folder that it used before.

## Jobs, sleep, and logs

Logs live in `$REGULAR_STAFF_ROOT/logs/`. Mac cleanup truncates oversized live logs in place because launchd retains their open descriptors.
The login session owns all five jobs. Logout stops them. Sleep makes the home unreachable.
Calendar jobs missed during sleep run after wake. Several missed calendar events coalesce into one run.
The watchdog skips intervals during sleep. It resumes at a later interval and does not replay each missed check.
After login or a missed watchdog stretch, the first interval defers only a stale-checker alarm.
The next interval still alarms if the checker does not recover.
An absent login session or powered-off Mac provides no execution promise or catch-up guarantee.

Check `logs/maintenance.stdout.log`, `logs/maintenance.stderr.log`, and the corresponding `stall-watchdog` logs after a failure.
Use `launchctl print "gui/$(id -u)/$REGULAR_STAFF_LABEL.maintenance"` or the `.stall-watchdog` label to inspect the last exit status.
A job failure does not broaden cleanup permissions. Preserve the logs and repair the reported cause before another manual run.
